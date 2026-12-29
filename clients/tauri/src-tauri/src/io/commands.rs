use std::{fs, path::PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager};

use super::{
  fs::{
    atomic_write, canonical, decode_base64, document_key, file_mtime_ms, is_text_doc, resolve_link_target,
    sanitize_image_name, sanitize_image_subdir, unique_path, MAX_IMAGE_BYTES,
  },
  watch::watch_file,
  window::{focus_window, open_path},
  WindowRegistry,
};

#[derive(Serialize)]
pub struct ReadResult {
  path: String,
  content: String,
  mtime_ms: u64,
  /// 磁盘字节数。前端用它决定是否进入大文件模式——用字符数（UTF-16 码元）
  /// 判会把中文文档的阈值抬高约 3 倍，且和用户在资源管理器里看到的大小对不上。
  byte_len: u64,
}

#[derive(Serialize)]
pub struct WriteResult {
  ok: bool,
  #[serde(skip_serializing_if = "Option::is_none")]
  conflict: Option<bool>,
  #[serde(skip_serializing_if = "Option::is_none")]
  current_mtime_ms: Option<u64>,
}

/// 打开文档里的本地链接：同一文件已打开就聚焦那个窗口，否则开一个新窗口。
///
/// 路径解析与校验都在这里（web 层只传「当前文档 + 链接原文」）——`paths.ts` 顶上
/// 那句「真正的路径权威在壳侧」就是这条。
///
/// **建窗必须跳出本次调用**（`std::thread::spawn`），不能在这个函数体里直接调
/// `open_path`。理由与 lib.rs 的 single-instance 回调、snap.rs 的窗口过程同源：
/// 同步命令是在 IPC 回调所在线程上跑完的（Windows 是 WebView2 的
/// `WebMessageReceived`、macOS 是 `WKScriptMessageHandler`），那里正处在 UI 线程
/// 的 COM / 消息派发内部。此时 `WebviewWindowBuilder::build()` 会内联进
/// `handle_user_message`，wry 再嵌套 pump 一条新 WebView 控制器的创建流程——
/// 外层等内层、内层等外层，UI 线程再也回不来。
///
/// 实测症状（v0.39.4，点文档里的 `[MANUAL.md](./MANUAL.md)`）：点击没有任何反应
/// （invoke 永不 resolve，连失败 toast 都出不来），随后整个应用卡死、关不掉。
/// 窗口在另一个线程里建，`open_path` 经事件循环投递回主线程，与菜单「最近打开」
/// 走同一条安全路径。
#[tauri::command]
pub fn open_link(app: AppHandle, doc_path: String, href: String) -> Result<(), String> {
  let target = resolve_link_target(&doc_path, &href)?;
  if !target.is_file() {
    return Err("missing".into());
  }
  if !is_text_doc(&target) {
    return Err("not_text".into());
  }
  // 校验仍是同步的（快、且失败码要回给 web 层），只有建窗这一步离开 IPC 线程。
  let path = target.to_string_lossy().into_owned();
  std::thread::spawn(move || open_path(&app, &path));
  Ok(())
}

#[tauri::command]
pub fn read_file(path: String) -> Result<ReadResult, String> {
  let p = std::path::Path::new(&path);
  let content = fs::read_to_string(p).map_err(|e| e.to_string())?;
  // mtime 与字节数来自同一次 metadata，不额外读盘
  let md = fs::metadata(p).ok();
  let mtime_ms = md
    .as_ref()
    .and_then(|m| m.modified().ok())
    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
    .map(|d| d.as_millis() as u64)
    .unwrap_or(0);
  let byte_len = md.map(|m| m.len()).unwrap_or_else(|| content.len() as u64);
  Ok(ReadResult {
    path,
    content,
    mtime_ms,
    byte_len,
  })
}

/// 拖入图片的字节读取：web 层拿到后包成 File 走既有插入管线（落点定位、
/// 复制进 assets、插相对路径都不变）。与 read_file 同权限模型——用户显式
/// 拖入的文件，读它的字节就是「插入」动作的一部分。
#[tauri::command]
pub fn read_file_bytes(path: String) -> Result<Vec<u8>, String> {
  fs::read(&path).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn write_file(
  window: tauri::Window,
  app: AppHandle,
  path: String,
  content: String,
  mtime_ms: u64,
  force: Option<bool>,
) -> Result<WriteResult, String> {
  let label = window.label();
  let registry = app.state::<WindowRegistry>();
  let changed = !registry.owns(label, &document_key(&path));
  match write_document(&registry, label, &path, &content, mtime_ms, force, || {
    watch_file(&app, label, &path)
  }) {
    Ok(result) => {
      if result.ok && changed {
        remember_document(&app, &path);
      }
      Ok(result)
    }
    Err(WriteError::Occupied(owner)) => {
      focus_window(&app, &owner);
      Err("document_in_use".into())
    }
    Err(WriteError::Io(err)) => Err(err.to_string()),
  }
}

#[derive(Debug)]
enum WriteError {
  Occupied(String),
  Io(std::io::Error),
}

/// 冲突、写入失败和强制覆盖都走同一条路径。只有写盘成功才换绑，写盘期间不持锁。
fn write_document<W>(
  registry: &WindowRegistry<W>,
  label: &str,
  path: &str,
  content: &str,
  mtime_ms: u64,
  force: Option<bool>,
  watch: impl FnOnce() -> Option<W>,
) -> Result<WriteResult, WriteError> {
  let _claim = registry.claim_write(label, document_key(path)).map_err(WriteError::Occupied)?;
  let p = std::path::Path::new(path);
  // 目标不存在（另存为新文件）时无冲突可言，直接写。
  let exists = p.exists();
  let current = file_mtime_ms(p).unwrap_or(0);
  if !force.unwrap_or(false) && exists && current != mtime_ms {
    return Ok(WriteResult {
      ok: false,
      conflict: Some(true),
      current_mtime_ms: Some(current),
    });
  }
  atomic_write(p, content.as_bytes()).map_err(WriteError::Io)?;
  registry.bind(label, document_key(path), path, watch).map_err(WriteError::Occupied)?;
  let after = file_mtime_ms(p).unwrap_or(current);
  Ok(WriteResult {
    ok: true,
    conflict: None,
    current_mtime_ms: Some(after),
  })
}

/// 把「另存为」选定的路径写成二进制。Mermaid 导出的 SVG / PNG / JPEG 走这里。
///
/// 不走 write_file：那条有文档的 mtime 冲突，而且内容是字符串。路径由保存对话框给出。
#[tauri::command]
pub fn write_bytes(path: String, bytes_base64: String) -> Result<(), String> {
  let p = std::path::Path::new(&path);
  if !p.is_absolute() {
    return Err("path must be absolute".into());
  }
  let bytes = decode_base64(&bytes_base64)?;
  if bytes.is_empty() {
    return Err("empty file".into());
  }
  if bytes.len() > 40 * 1024 * 1024 {
    return Err("file too large".into());
  }
  atomic_write(p, &bytes).map_err(|e| e.to_string())
}

/// 正文里的链接交给系统浏览器打开。
///
/// 安全：只放行 http/https/mailto。这条命令由 Web 层用文档内容里的 href 调用，
/// 而文档内容不可信——若不做白名单，一篇 md 里的 `file:///etc/passwd` 或
/// 自定义协议就能被一键触发。校验放壳侧，Web 侧的 safeHref 只是第一道。
#[tauri::command]
pub fn open_url(url: String) -> Result<(), String> {
  let u = url.trim();
  let lower = u.to_ascii_lowercase();
  let allowed = lower.starts_with("http://")
    || lower.starts_with("https://")
    || lower.starts_with("mailto:");
  if !allowed {
    return Err(format!("refused to open non-http url: {u}"));
  }
  crate::menu::open_external(u).map_err(|e| e.to_string())
}

/// 用系统默认应用打开当前文件：联动其他编辑器（复杂编辑、预览）的逃生口。
/// 路径来自 Web 侧当前文档——它本身就是打开过的磁盘文件，不扩大权限面。
#[tauri::command]
pub fn open_with_default(path: String) -> Result<(), String> {
  let p = PathBuf::from(&path);
  if !p.is_absolute() {
    return Err(format!("not an on-disk file: {path}"));
  }
  #[cfg(target_os = "macos")]
  let r = std::process::Command::new("open").arg(&p).spawn();
  #[cfg(target_os = "windows")]
  let r = std::process::Command::new("explorer").arg(&p).spawn();
  #[cfg(not(any(target_os = "macos", target_os = "windows")))]
  let r = std::process::Command::new("xdg-open").arg(&p).spawn();
  r.map(|_| ()).map_err(|e| e.to_string())
}

/// 用**用户指定的应用**打开当前文件（设置里的「用其他应用打开」）。
/// 约定与图片自定义命令一致：可执行文件 + 参数数组，文件路径追加在最后——
/// 不拼 shell 字符串，所以没有注入面。app 为空时调用方回退到 open_with_default。
#[tauri::command]
pub fn open_with_app(path: String, app: String, args: Vec<String>) -> Result<(), String> {
  let p = PathBuf::from(&path);
  if !p.is_absolute() {
    return Err(format!("not an on-disk file: {path}"));
  }
  let exe = app.trim();
  if exe.is_empty() {
    return Err("empty external app".into());
  }
  let mut cmd = std::process::Command::new(exe);
  cmd.args(&args).arg(&p);
  // macOS 的外部应用是 .app 包：直接 spawn 包路径会失败，包内的真正可执行体在
  // Contents/MacOS/ 下。交给系统的 open -a 去解析包，是最省事也最稳的做法。
  #[cfg(target_os = "macos")]
  if exe.ends_with(".app") {
    return std::process::Command::new("open")
      .args(["-a", exe])
      .arg(&p)
      .spawn()
      .map(|_| ())
      .map_err(|e| e.to_string());
  }
  #[cfg(windows)]
  {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
  }
  cmd.spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// 「用其他应用打开」的展示信息：显示名 + 图标 PNG（设置面板应用列表用）。
/// 纯装饰性查询，拿不到就退回基名/无图标，不为装饰报错——细节见 io/appinfo.rs。
#[tauri::command]
pub fn app_info(path: String) -> super::appinfo::AppInfo {
  super::appinfo::app_info(&path)
}

/// 在系统文件管理器中显示当前文件（Finder 显示 / 资源管理器选中）。
#[tauri::command]
pub fn reveal_in_folder(path: String) -> Result<(), String> {
  let p = PathBuf::from(&path);
  if !p.is_absolute() {
    return Err(format!("not an on-disk file: {path}"));
  }
  #[cfg(target_os = "macos")]
  let r = std::process::Command::new("open").arg("-R").arg(&p).spawn();
  #[cfg(target_os = "windows")]
  let r = {
    // explorer 的 `/select,` 认不出混合分隔符（`D:\dir/sub/file`），会把整串当成
    // 无效目标、退到默认目录（用户看到的是"打开了桌面"）。统一成反斜杠再传。
    let target = p.to_string_lossy().replace('/', "\\");
    std::process::Command::new("explorer")
      .arg(format!("/select,{target}"))
      .spawn()
  };
  #[cfg(not(any(target_os = "macos", target_os = "windows")))]
  let r = {
    let dir = p.parent().unwrap_or_else(|| std::path::Path::new("."));
    std::process::Command::new("xdg-open").arg(dir).spawn()
  };
  r.map(|_| ()).map_err(|e| e.to_string())
}

/// 读系统剪贴板（右键菜单里的「粘贴」用）。
///
/// 为什么不让 web 层直接调 clipboard-manager 插件：这里只走自定义命令，
/// 不给 webview 开插件通配能力（同文件读写那条规矩，见 capabilities 的说明）。
///
/// **必须是 async**：插件自己警告 read_text 不能跑在主线程（Linux 上会死锁，
/// 尤其是复制源就是本应用里刚复制的文本时）。同步命令默认在主线程执行，
/// 这个函数体里没有 await，所以它只借到 async 运行时的线程上跑，不会挡 UI。
#[tauri::command]
pub async fn read_clipboard(app: AppHandle) -> Result<String, String> {
  use tauri_plugin_clipboard_manager::ClipboardExt;
  app.clipboard().read_text().map_err(|e| e.to_string())
}

/// 把图片像素写入系统剪贴板（图片菜单的「复制图片」）。
///
/// `source` 是三类之一：已打开文档目录内的绝对路径、http(s) 图床地址、
/// `data:image/…;base64,…`。和 read_clipboard 一样必须是 async，剪贴板不能占主线程。
#[tauri::command]
pub async fn copy_image(window: tauri::Window, app: AppHandle, source: String) -> Result<(), String> {
  super::clipboard_image::copy_image(&app, window.label(), &source).await
}

#[tauri::command]
pub fn take_pending_open(window: tauri::Window, app: AppHandle) -> Option<String> {
  app.state::<WindowRegistry>().take_pending(window.label())
}

/// 读取设置 JSON（app 配置目录 lector-settings.json）。无则 None。
#[tauri::command]
pub fn load_settings(app: AppHandle) -> Result<Option<serde_json::Value>, String> {
  let dir = super::portable::resolve_config_dir(&app)?;
  let path = dir.join("lector-settings.json");
  if !path.exists() {
    return Ok(None);
  }
  let s = fs::read_to_string(&path).map_err(|e| e.to_string())?;
  Ok(Some(serde_json::from_str(&s).map_err(|e| e.to_string())?))
}

/// 写设置 JSON。前端已用 core normalizeSettings 校验，壳只负责落盘。
#[tauri::command]
pub fn save_settings(app: AppHandle, settings: serde_json::Value) -> Result<(), String> {
  let dir = super::portable::resolve_config_dir(&app)?;
  fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
  let path = dir.join("lector-settings.json");
  let text = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
  atomic_write(&path, text.as_bytes()).map_err(|e| e.to_string())?;
  Ok(())
}

const RECENT_MAX: usize = 20;

fn recent_file(app: &AppHandle) -> Result<PathBuf, String> {
  let dir = super::portable::resolve_config_dir(app)?;
  Ok(dir.join("lector-recent.json"))
}

/// 最近打开列表（读接口，新在前）。
///
/// 壳一直在维护 lector-recent.json，但之前只喂给原生菜单；而 Windows/Linux 不建原生菜单
/// （避开初始化闪现），那份列表在界面上完全没有入口——数据在，用户够不着。
#[tauri::command]
pub fn recent_list(app: AppHandle) -> Vec<String> {
  load_recent(&app)
}

/// 清空「最近打开」。空态列表给了 Web 层「清空」入口（Windows/Linux 没有原生菜单，
/// 只读不给清等于耍流氓）；写入仍只在壳里发生，Web 拿到的只是这一个动作。
#[tauri::command]
pub fn recent_clear(app: AppHandle) {
  clear_recent(&app);
}

/// 前端未捕获异常 / 未处理拒绝的回传口。
///
/// release 下 WebView 控制台没人收，`console.error` 等于丢掉；前端把漏网异常经这里
/// 写进壳的文件日志（log 插件的文件 target），排障时才有证据。
/// 只接 level + message，不接任意路径——同 read_clipboard，不给 web 开插件通配能力，
/// 所以走自定义命令而不是暴露 log 插件。
#[tauri::command]
pub fn web_log(level: String, message: String) {
  match level.as_str() {
    "warn" => log::warn!(target: "web", "{message}"),
    "info" => log::info!(target: "web", "{message}"),
    _ => log::error!(target: "web", "{message}"),
  }
}

#[derive(Serialize)]
pub struct AppDirs {
  data: String,
  logs: String,
}

/// 数据目录与日志目录的解析结果：设置面板「维护」用它显示路径并打开。
///
/// 便携模式下两个都在程序目录旁（各函数已解析），Web 只拿到这两条路径，
/// 不去碰任意路径——打开动作仍走 open_with_default。
#[tauri::command]
pub fn app_dirs(app: AppHandle) -> Result<AppDirs, String> {
  let data = super::portable::resolve_config_dir(&app)?;
  let logs = super::portable::log_dir()
    .or_else(|| app.path().app_log_dir().ok())
    .ok_or_else(|| "no log dir".to_string())?;
  Ok(AppDirs {
    data: data.to_string_lossy().into_owned(),
    logs: logs.to_string_lossy().into_owned(),
  })
}

/// 读「最近打开」列表（新在前）。文件缺失或损坏都当空表。
pub fn load_recent(app: &AppHandle) -> Vec<String> {
  let Ok(path) = recent_file(app) else {
    return Vec::new();
  };
  let Ok(s) = fs::read_to_string(&path) else {
    return Vec::new();
  };
  serde_json::from_str::<Vec<String>>(&s).unwrap_or_default()
}

fn save_recent(app: &AppHandle, list: &[String]) {
  let Ok(path) = recent_file(app) else {
    return;
  };
  if let Some(dir) = path.parent() {
    let _ = fs::create_dir_all(dir);
  }
  if let Ok(text) = serde_json::to_string_pretty(&list) {
    let _ = atomic_write(&path, text.as_bytes());
  }
}

/// 去重置顶、截断到上限。纯函数，便于测试。
fn push_recent_list(mut list: Vec<String>, path: String) -> Vec<String> {
  list.retain(|p| p != &path);
  list.insert(0, path);
  list.truncate(RECENT_MAX);
  list
}

/// 打开一篇文档后登记到「最近打开」。壳单点读写，Web 不参与。
fn push_recent(app: &AppHandle, path: &str) {
  let list = push_recent_list(load_recent(app), path.to_string());
  save_recent(app, &list);
}

pub fn remove_recent(app: &AppHandle, path: &str) {
  let mut list = load_recent(app);
  list.retain(|p| p != path);
  save_recent(app, &list);
}

pub fn clear_recent(app: &AppHandle) {
  save_recent(app, &[]);
}

#[tauri::command]
pub fn bind_document(
  window: tauri::Window,
  app: AppHandle,
  path: Option<String>,
  untitled: bool,
) -> bool {
  let registry = app.state::<WindowRegistry>();
  let label = window.label();
  let Some(path) = path else {
    registry.unbind(label, untitled);
    return true;
  };
  if let Err(owner) = registry.bind(label, document_key(&path), &path, || watch_file(&app, label, &path)) {
    focus_window(&app, &owner);
    return false;
  }
  remember_document(&app, &path);
  true
}

fn remember_document(app: &AppHandle, path: &str) {
  push_recent(app, path);
  let _ = crate::menu::create(app);
}

#[derive(Serialize)]
pub struct SaveImageResult {
  relative_path: String,
  /// 落盘的绝对路径：命令模式要把这张图的路径交给用户命令，壳端返回真实盘符。
  abs_path: Option<String>,
}

#[tauri::command]
pub fn save_image(
  window: tauri::Window,
  app: AppHandle,
  doc_path: String,
  filename: String,
  bytes_base64: String,
  subdir: Option<String>,
) -> Result<SaveImageResult, String> {
  let canon = canonical(&doc_path).ok_or_else(|| "document path not found".to_string())?;
  let registry = app.state::<WindowRegistry>();
  if !registry.owns(window.label(), &canon) {
    return Err("document is not bound to this window".into());
  }
  let name = sanitize_image_name(&filename).ok_or_else(|| "invalid image name".to_string())?;
  let parent = canon.parent().ok_or_else(|| "no parent dir".to_string())?;
  // 目标子目录：缺省 `images`（老行为）；传了就校验为单段相对路径。
  let sub = match &subdir {
    None => "images".to_string(),
    Some(s) => sanitize_image_subdir(s).ok_or_else(|| "invalid image subdir".to_string())?,
  };
  let dir = parent.join(&sub);
  fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
  let dest = unique_path(&dir, &name);
  let bytes = decode_base64(&bytes_base64)?;
  if bytes.is_empty() {
    return Err("empty image".into());
  }
  if bytes.len() > MAX_IMAGE_BYTES {
    return Err("image too large".into());
  }
  atomic_write(&dest, &bytes).map_err(|e| e.to_string())?;
  let file = dest
    .file_name()
    .map(|s| s.to_string_lossy().into_owned())
    .unwrap_or(name);
  Ok(SaveImageResult {
    relative_path: format!("{sub}/{file}").replace('\\', "/"),
    abs_path: Some(dest.to_string_lossy().into_owned()),
  })
}

// ───────────────────── 图片临时暂存（不保存本地副本时的中转） ─────────────────────
// 「不留本地副本」的图片照样要交给上传命令，而命令吃的是**绝对路径**，
// 所以得先有一个真文件。它落在系统临时目录下的 lector-stage/，上传完就删；
// 文档目录始终干净（万一进程被杀，脏的也是系统会回收的临时目录）。

/// 暂存目录。discard 也按它收口：这条命令由 Web 层调用，不能变成删任意路径的口子。
fn stage_dir() -> PathBuf {
  std::env::temp_dir().join("lector-stage")
}

/// 把图片字节写成临时文件，返回绝对路径（交给上传命令）。
#[tauri::command]
pub fn stage_image(filename: String, bytes_base64: String) -> Result<String, String> {
  let name = sanitize_image_name(&filename).ok_or_else(|| "invalid image name".to_string())?;
  let dir = stage_dir();
  fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
  let bytes = decode_base64(&bytes_base64)?;
  if bytes.is_empty() {
    return Err("empty image".into());
  }
  if bytes.len() > MAX_IMAGE_BYTES {
    return Err("image too large".into());
  }
  let dest = unique_path(&dir, &name);
  atomic_write(&dest, &bytes).map_err(|e| e.to_string())?;
  Ok(dest.to_string_lossy().into_owned())
}

/// 删掉一个暂存文件。canonicalize 之后再比前缀——软链接指到暂存目录外也删不掉。
#[tauri::command]
pub fn discard_staged_image(path: String) -> Result<(), String> {
  let dir = fs::canonicalize(stage_dir()).map_err(|e| e.to_string())?;
  let target = fs::canonicalize(&path).map_err(|e| e.to_string())?;
  if !target.starts_with(&dir) {
    return Err("not a staged image".into());
  }
  fs::remove_file(&target).map_err(|e| e.to_string())
}

/// web 层就绪信号：此刻 WebView2 必然可见且完成置顶，snap 覆盖层此时 raise
/// 才能稳稳压在它上面（竞态细节见 snap.rs::raise 的注释）。每个窗口的页面
/// 各调一次，命令按调用方窗口各自处理，天然多窗口安全。
#[tauri::command]
pub fn webview_ready(window: tauri::WebviewWindow) {
  #[cfg(target_os = "windows")]
  if let Ok(hwnd) = window.hwnd() {
    crate::snap::raise(hwnd.0 as isize);
  }
  #[cfg(not(target_os = "windows"))]
  let _ = window;
}

/// 界面缩放：改 WebView 的**原生 zoom factor**，而不是给 `<html>` 打 CSS `zoom`。
///
/// CSS zoom 只缩放绘制、不改布局视口：`100vh` 高的骨架按未缩放视口排完、再被整体
/// 放大/缩小，于是放大时状态行被顶到窗口外（还要滚一下才够得着），缩小时窗口底部留
/// 一条空带。原生 zoom 改的是布局视口本身（和浏览器 Ctrl+± 同一套），`100vh` 始终
/// 等于可见高度，命中区与坐标也跟着缩放。
///
/// 范围与前端 `uiZoom` 的 clamp（70–160）一致，这里放宽到 0.2–5.0 只为兜底防脏值。
#[tauri::command]
pub fn set_zoom(window: tauri::WebviewWindow, scale: f64) -> Result<(), String> {
  if !scale.is_finite() || !(0.2..=5.0).contains(&scale) {
    return Err("zoom scale out of range".into());
  }
  window.set_zoom(scale).map_err(|e| e.to_string())
}

/// macOS 红绿灯中心距窗口顶（逻辑点）。Web 顶栏用它算 padding，不搬灯。
#[tauri::command]
pub async fn macos_traffic_light_center(window: tauri::WebviewWindow) -> Result<f64, String> {
  #[cfg(target_os = "macos")]
  {
    super::window::traffic_light_center_from_top(&window)
  }
  #[cfg(not(target_os = "macos"))]
  {
    let _ = window;
    Err("macos only".into())
  }
}

/// 同步窗口标题与脏状态（一次调用，避免「标题先到、脏点后到」的中间帧）。
///
/// 原生标题此前只在建窗时设一次：另存为换路径、新建未命名文档之后，
/// 任务栏 / Alt-Tab / Mission Control 都停在建窗时的旧名——Web 层在
/// 文档名或脏状态变化时调它（windowTitle.ts，有去重，不是每键一次 IPC）。
///
/// 脏指示按平台给：macOS 画在关闭按钮的原生红点上（NSWindow documentEdited，
/// mac 用户的肌肉记忆），标题保持干净；Windows / Linux 没有 document-edited
/// 概念，退化为原生标题加 "● " 前缀。
#[tauri::command]
pub fn set_window_state(window: tauri::WebviewWindow, title: String, dirty: bool) -> Result<(), String> {
  #[cfg(target_os = "macos")]
  {
    window.set_title(&title).map_err(|e| e.to_string())?;
    super::window::set_document_edited(&window, dirty)
  }
  #[cfg(not(target_os = "macos"))]
  {
    window
      .set_title(&super::window::title_with_dirty(&title, dirty))
      .map_err(|e| e.to_string())
  }
}

// ───────────────────── 图片上传命令（用户配置，命令模式专用） ─────────────────────
// 契约：`executable [args…] <图片绝对路径>` → stdout 每行一个 http(s) URL。
// 注意：这是「用户显式配置要执行什么」的退路，不是 Web 层可随手调用的任意 shell。
// 所以故意不用 shell（Command 直接 spawn，不解析 `;` `&&` `$(...)`），
// 也不传额外环境变量，只把图片路径追加在最后。

#[derive(Serialize, Default)]
pub struct ImageCommandResult {
  ok: bool,
  url: Option<String>,
  error: Option<String>,
  stdout: String,
  stderr: String,
  exit_code: Option<i32>,
}

/// 执行用户配置的图床上传命令：`executable [args…] <image_path>`。
/// std 没有 wait_timeout，所以用轮询实现超时（每 100ms 探一次，到时 kill）。
fn run_command(executable: &str, args: &[String], image_path: &str, timeout_ms: u64) -> ImageCommandResult {
  use std::process::{Command as StdCommand, Stdio};

  let mut res = ImageCommandResult::default();
  if executable.trim().is_empty() {
    res.error = Some("empty image command".into());
    return res;
  }
  let mut cmd = StdCommand::new(executable);
  cmd.args(args).arg(image_path).stdin(Stdio::null());
  #[cfg(windows)]
  {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW：别让截图工具的命令窗口在旁边闪现
  }
  let mut child = match cmd.stdout(Stdio::piped()).stderr(Stdio::piped()).spawn() {
    Ok(c) => c,
    Err(e) => {
      res.error = Some(format!("spawn failed: {e}"));
      return res;
    }
  };

  let deadline = std::time::Instant::now() + std::time::Duration::from_millis(timeout_ms);
  loop {
    match child.try_wait() {
      Ok(Some(status)) => {
        res.exit_code = status.code();
        break;
      }
      Ok(None) => {
        if std::time::Instant::now() >= deadline {
          let _ = child.kill();
          res.error = Some(format!("timed out after {timeout_ms}ms"));
          return res;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
      }
      Err(e) => {
        res.error = Some(format!("wait failed: {e}"));
        return res;
      }
    }
  }

  let output = match child.wait_with_output() {
    Ok(o) => o,
    Err(e) => {
      res.error = Some(format!("read output failed: {e}"));
      return res;
    }
  };
  res.stdout = String::from_utf8_lossy(&output.stdout).into_owned();
  res.stderr = String::from_utf8_lossy(&output.stderr).into_owned();
  if let Some(code) = res.exit_code {
    if code != 0 {
      res.error = Some(format!("exit code {code}"));
      return res;
    }
  }
  // 契约：非零退出/超时/无 URL 都算失败；stdout 首个 http(s) URL 才算成功。
  let url = res
    .stdout
    .split('\n')
    .map(|l| l.trim())
    .find(|l| l.starts_with("http://") || l.starts_with("https://"));
  match url {
    Some(u) => {
      res.ok = true;
      res.url = Some(u.to_string());
    }
    None => {
      res.error = Some("command succeeded but no http(s) URL on stdout".into());
    }
  }
  res
}

#[tauri::command]
pub async fn run_image_command(
  executable: String,
  args: Vec<String>,
  image_path: String,
  timeout_ms: u64,
) -> ImageCommandResult {
  run_command(&executable, &args, &image_path, timeout_ms)
}

/// 设置面板「测试命令」：喂一个内置 1×1 PNG，看它吐不吐 URL。不落任何库。
#[tauri::command]
pub fn test_image_command(executable: String, args: Vec<String>, timeout_ms: u64) -> ImageCommandResult {
  static PIXEL: &[u8] = &[
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
    0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90,
    0x77, 0x53, 0xDE, 0x00, 0x00, 0x00, 0x0C, 0x49, 0x44, 0x41, 0x54, 0x08, 0xD7, 0x63, 0xF8,
    0xCF, 0xC0, 0x00, 0x00, 0x00, 0x03, 0x00, 0x01, 0x00, 0x01, 0x3D, 0x3C, 0x3B, 0x78, 0x00,
    0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
  ];
  let tmp = std::env::temp_dir().join("lector-test-pixel.png");
  let _ = std::fs::write(&tmp, PIXEL);
  let r = run_command(&executable, &args, tmp.to_string_lossy().as_ref(), timeout_ms);
  let _ = std::fs::remove_file(&tmp);
  r
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::io::fs::{tdir, tmp_leftovers};

  #[test]
  fn write_conflict_when_mtime_differs() {
    let registry = WindowRegistry::<()>::default();
    let dir = tdir("conflict");
    let path = dir.join("a.md");
    atomic_write(&path, b"a").unwrap();
    let real = file_mtime_ms(&path).unwrap();
    assert!(real > 0, "mtime must be readable, otherwise the check is vacuous");
    // 用「一分钟前」而不是 real-1：有些文件系统 mtime 粒度是秒，减 1 毫秒可能
    // 落回同一个值，断言就变成随机的。
    let old = dir.join("old.md");
    registry.bind("main", old.clone(), "old.md", || Some(())).unwrap();
    let stale = real.saturating_sub(60_000);
    let raw = path.to_string_lossy();
    let res = write_document(&registry, "main", &raw, "b", stale, Some(false), || Some(())).unwrap();
    assert_eq!(res.ok, false);
    assert_eq!(res.conflict, Some(true));
    assert!(registry.owns("main", &old));
    assert_eq!(registry.owner(&path.canonicalize().unwrap()), None);
    assert_eq!(fs::read_to_string(&path).unwrap(), "a");
    let forced = write_document(&registry, "main", &raw, "b", 0, Some(true), || Some(())).unwrap();
    assert!(forced.ok);
    assert!(registry.owns("main", &path.canonicalize().unwrap()));
    assert_eq!(registry.owner(&old), None);
    assert_eq!(fs::read_to_string(&path).unwrap(), "b");
    let _ = fs::remove_dir_all(&dir);
  }

  #[test]
  fn write_new_file_without_conflict() {
    let registry = WindowRegistry::<()>::default();
    let dir = tdir("newfile");
    let path = dir.join("brand-new.md");
    let raw = path.to_string_lossy();
    let key = document_key(&raw);
    registry.unbind("main", true);
    let res = write_document(&registry, "main", &raw, "hi", 0, Some(false), || Some(())).unwrap();
    assert!(res.ok);
    assert_eq!(fs::read_to_string(&path).unwrap(), "hi");
    assert_eq!(key, path.canonicalize().unwrap());
    assert!(registry.owns("main", &key));
    assert!(tmp_leftovers(&dir).is_empty());
    let _ = fs::remove_dir_all(&dir);
  }

  #[test]
  fn failed_save_as_preserves_binding_and_never_overwrites_another_window() {
    let dir = tdir("save-as-binding");
    let registry = WindowRegistry::<()>::default();
    let old = dir.join("old.md");
    let target = dir.join("other.md");
    fs::write(&target, "original").unwrap();
    let key = target.canonicalize().unwrap();
    registry.bind("main", old.clone(), "old.md", || Some(())).unwrap();
    registry.bind("other", key.clone(), "other.md", || Some(())).unwrap();
    let save = |p: &std::path::Path| {
      write_document(&registry, "main", &p.to_string_lossy(), "new", 0, Some(true), || {
        panic!("写失败不应换绑")
      })
    };
    assert!(matches!(save(&target), Err(WriteError::Occupied(label)) if label == "other"));
    assert_eq!(fs::read_to_string(&target).unwrap(), "original");
    assert!(registry.owns("other", &key));
    let missing = dir.join("missing").join("x.md");
    assert!(matches!(save(&missing), Err(WriteError::Io(_))));
    assert_eq!(registry.owner(&missing), None);
    assert!(registry.owns("main", &old));
    let _ = fs::remove_dir_all(dir);
  }

  #[test]
  fn push_recent_dedupes_and_caps() {
    let list: Vec<String> = (0..25).map(|i| format!("/tmp/f{i}.md")).collect();
    let list = push_recent_list(list, "/tmp/f3.md".into());
    assert_eq!(list.len(), RECENT_MAX);
    assert_eq!(list[0], "/tmp/f3.md");
    assert_eq!(list.iter().filter(|p| p.as_str() == "/tmp/f3.md").count(), 1);
    let list = push_recent_list(Vec::new(), "/tmp/a.md".into());
    assert_eq!(list, vec!["/tmp/a.md".to_string()]);
  }

  #[test]
  fn run_command_rejects_empty_executable() {
    let r = run_command("", &[], "/tmp/x.png", 1000);
    assert!(!r.ok);
    assert!(r.error.as_deref().unwrap().contains("empty"));
  }

  #[test]
  fn run_command_spawn_failure_is_error_not_panic() {
    // 不存在的可执行：spawn 直接返回 Err，不应 panic；结果 ok=false、有 error。
    let r = run_command("/this/does/not/exist/__nope__", &[], "/tmp/x.png", 1000);
    assert!(!r.ok);
    assert!(r.error.is_some());
  }

  #[test]
  fn staged_image_roundtrip_and_discard() {
    // 1×1 PNG 的 base64（与 test_image_command 里那份同一个像素）
    let png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR42mP8z8BQz0AEAAABAgAB\
               oTVHKQAAAABJRU5ErkJggg==";
    let staged = stage_image("shot.png".into(), png.into()).unwrap();
    let path = PathBuf::from(&staged);
    assert!(path.is_file());
    // 两边都 canonicalize 再比：macOS 的 temp_dir() 是 /var/…，真身是 /private/var/…
    assert!(fs::canonicalize(&path)
      .unwrap()
      .starts_with(fs::canonicalize(stage_dir()).unwrap()));
    discard_staged_image(staged.clone()).unwrap();
    assert!(!path.exists());

    // 暂存目录外的文件：一条命令都不许删
    let outside = tdir("discard").join("keep.png");
    atomic_write(&outside, b"x").unwrap();
    assert!(discard_staged_image(outside.to_string_lossy().into()).is_err());
    assert!(outside.is_file());
    let _ = fs::remove_dir_all(outside.parent().unwrap());
  }
}
