use std::path::{Path, PathBuf};

use notify::RecommendedWatcher;
use tauri::{AppHandle, Emitter, EventTarget};

use super::fs::{document_key, file_mtime_ms};

/// 事件路径与目标路径是否指向同一个文件。
///
/// Windows 的文件系统大小写不敏感，而 notify 报回来的大小写可能与用户打开时不同
/// （`C:\x\README.md` vs 磁盘上的 `readme.md`）——直接 `==` 会漏掉这次外部变更，
/// 表现为"别的程序改了文件，Lector 没有任何反应"。
fn paths_equal(a: &Path, b: &Path) -> bool {
  #[cfg(windows)]
  {
    let a_s = a.as_os_str().to_string_lossy();
    let b_s = b.as_os_str().to_string_lossy();
    a_s.eq_ignore_ascii_case(b_s.as_ref())
  }
  #[cfg(not(windows))]
  {
    a == b
  }
}

/// 监听文件所在目录，变化时 emit lector:file-changed。
pub(crate) fn watch_file(app: &AppHandle, label: &str, path: &str) -> Option<RecommendedWatcher> {
  let label = label.to_owned();
  let app = app.clone();
  watch_path(path, move |original, mtime_ms| {
    let _ = app.emit_to(
      EventTarget::webview_window(label.clone()),
      "lector:file-changed",
      serde_json::json!({ "path": original, "mtime_ms": mtime_ms }),
    );
  })
}

/// 系统事件可能带回规范化路径（例如 macOS 的 /private/var），前端按原始路径精确比对。
fn watch_path(path: &str, emit: impl Fn(&str, u64) + Send + 'static) -> Option<RecommendedWatcher> {
  use notify::{RecursiveMode, Watcher};
  let target = PathBuf::from(path);
  let key = document_key(path);
  let dir = target.parent().unwrap_or_else(|| Path::new(".")).to_path_buf();
  let mut watcher = match notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
    if let Ok(ev) = res {
      if ev
        .paths
        .iter()
        .any(|p| paths_equal(p, &target) || paths_equal(p, &key))
      {
        emit(
          &target.to_string_lossy(),
          file_mtime_ms(&target).unwrap_or_default(),
        );
      }
    }
  }) {
    Ok(w) => w,
    Err(e) => {
      log::warn!("watcher init failed: {e}");
      return None;
    }
  };
  if let Err(e) = watcher.watch(&dir, RecursiveMode::NonRecursive) {
    log::warn!("watch failed: {e}");
    return None;
  }
  Some(watcher)
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::io::{fs::tdir, WindowRegistry};
  use std::{fs, sync::mpsc, time::Duration};

  #[test]
  fn watcher_reports_original_path_and_disconnects_on_close() {
    let dir = tdir("window-watch");
    let path = dir.join("note.md");
    fs::write(&path, "before").unwrap();
    let raw = path.to_string_lossy();
    let registry = WindowRegistry::default();
    let (tx, rx) = mpsc::channel();
    registry
      .bind("main", document_key(&raw), &raw, || {
        watch_path(&raw, move |original, _| {
          let _ = tx.send(original.to_string());
        })
      })
      .unwrap();
    fs::write(&path, "after").unwrap();
    assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap(), raw);
    registry.unbind("main", false);
    // 同次写入可能有多条事件，排空后发送端必须随监听器一起销毁。
    loop {
      match rx.recv_timeout(Duration::from_secs(5)) {
        Ok(_) => continue,
        Err(mpsc::RecvTimeoutError::Disconnected) => break,
        Err(mpsc::RecvTimeoutError::Timeout) => panic!("关文档后监听器未释放"),
      }
    }
    let _ = fs::remove_dir_all(dir);
  }
}
