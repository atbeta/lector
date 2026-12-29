//! 文件与窗口 IO。按域拆成子模块只为可读性——对外仍是 `crate::io::*` 一个面。
//!
//! 命令函数定义在 `commands`：`#[tauri::command]` 生成的包装宏只在定义模块里
//! 可达，所以 `lib.rs` 的 `generate_handler!` 必须写 `io::commands::<name>`，
//! 不能走下面的重导出。

pub(crate) mod appinfo;
pub(crate) mod clipboard_image;
pub(crate) mod commands;
pub(crate) mod fs;
pub(crate) mod portable;
mod binding;
mod watch;
mod window;

pub use commands::{clear_recent, load_recent, remove_recent};
pub use fs::{is_image_ext, is_text_doc};
pub use binding::WindowRegistry;
pub use window::{
  close_unused_startup_window, ensure_main_window, ensure_startup_window_if_idle, forget_window,
  focus_window, open_path, schedule_startup_window,
};
