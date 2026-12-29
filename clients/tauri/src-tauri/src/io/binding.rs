use std::{
  collections::HashMap,
  path::{Path, PathBuf},
  sync::Mutex,
};

/// 空窗没有条目。取走待打开路径不释放占位，只有成功绑定的文档能访问图片目录。
enum Document<W> {
  Pending {
    key: PathBuf,
    path: Option<String>,
  },
  Untitled,
  Bound {
    key: PathBuf,
    path: String,
    watcher: Option<W>,
  },
}

struct State<W> {
  windows: HashMap<String, Document<W>>,
  // 另存为在写盘期间同时持有旧文档和新目标，失败时仅释放目标。
  writes: HashMap<PathBuf, String>,
}

impl<W> State<W> {
  fn owner(&self, target: &Path) -> Option<String> {
    self.writes.get(target).cloned().or_else(|| {
      self.windows.iter().find_map(|(label, doc)| match doc {
        Document::Pending { key, .. } | Document::Bound { key, .. } if key == target => Some(label.clone()),
        _ => None,
      })
    })
  }
}

/// 一个窗口至多一个文档。监听器随条目一起释放，无需拿原始路径反查规范化路径。
pub struct WindowRegistry<W = notify::RecommendedWatcher>(Mutex<State<W>>);

impl<W> Default for WindowRegistry<W> {
  fn default() -> Self {
    Self(Mutex::new(State {
      windows: HashMap::new(),
      writes: HashMap::new(),
    }))
  }
}

pub(super) struct WriteClaim<'a, W> {
  registry: &'a WindowRegistry<W>,
  key: PathBuf,
}

impl<W> Drop for WriteClaim<'_, W> {
  fn drop(&mut self) {
    crate::lock(&self.registry.0).writes.remove(&self.key);
  }
}

impl<W> WindowRegistry<W> {
  pub fn owner(&self, key: &Path) -> Option<String> {
    crate::lock(&self.0).owner(key)
  }

  pub fn is_empty(&self, label: &str) -> bool {
    !crate::lock(&self.0).windows.contains_key(label)
  }

  /// 在建窗前原子占位，不持锁调用 Tauri。跨线程建窗可能等待主线程事件循环。
  pub fn reserve(&self, label: &str, key: PathBuf, path: &str) -> Result<(), String> {
    let mut state = crate::lock(&self.0);
    if let Some(other) = state.owner(&key) {
      return Err(other);
    }
    state.windows.insert(
      label.into(),
      Document::Pending {
        key,
        path: Some(path.into()),
      },
    );
    Ok(())
  }

  pub(super) fn claim_write(&self, label: &str, key: PathBuf) -> Result<WriteClaim<'_, W>, String> {
    let mut state = crate::lock(&self.0);
    if let Some(other) = state.owner(&key) {
      if other != label || state.writes.contains_key(&key) {
        return Err(other);
      }
    }
    state.writes.insert(key.clone(), label.into());
    Ok(WriteClaim { registry: self, key })
  }

  pub fn take_pending(&self, label: &str) -> Option<String> {
    match crate::lock(&self.0).windows.get_mut(label) {
      Some(Document::Pending { path, .. }) => path.take(),
      _ => None,
    }
  }

  pub fn directory(&self, label: &str) -> Option<PathBuf> {
    match crate::lock(&self.0).windows.get(label) {
      Some(Document::Bound { key, .. }) => key.parent().map(Path::to_path_buf),
      _ => None,
    }
  }

  pub fn owns(&self, label: &str, target: &Path) -> bool {
    matches!(crate::lock(&self.0).windows.get(label), Some(Document::Bound { key, .. }) if key == target)
  }

  /// 建立监听和销毁旧监听均在锁外。建窗可能来自其他线程，提交时再检查一次归属。
  pub fn bind(
    &self,
    label: &str,
    key: PathBuf,
    path: &str,
    watch: impl FnOnce() -> Option<W>,
  ) -> Result<(), String> {
    {
      let state = crate::lock(&self.0);
      if let Some(other) = state.owner(&key).filter(|other| other != label) {
        return Err(other);
      }
      if let Some(Document::Bound {
        key: current,
        path: raw,
        watcher: Some(_),
      }) = state.windows.get(label)
      {
        if current == &key && raw == path {
          return Ok(());
        }
      }
    }
    let watcher = watch();
    let mut state = crate::lock(&self.0);
    if let Some(other) = state.owner(&key).filter(|other| other != label) {
      return Err(other);
    }
    let old = state.windows.insert(
      label.into(),
      Document::Bound {
        key,
        path: path.into(),
        watcher,
      },
    );
    drop(state);
    drop(old);
    Ok(())
  }

  pub fn unbind(&self, label: &str, untitled: bool) {
    let mut state = crate::lock(&self.0);
    let old = if untitled {
      state.windows.insert(label.into(), Document::Untitled)
    } else {
      state.windows.remove(label)
    };
    drop(state);
    drop(old);
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::rc::Rc;

  #[test]
  fn taking_pending_path_keeps_exclusive_claim_without_granting_access() {
    let registry = WindowRegistry::<()>::default();
    let key = PathBuf::from("notes/a.md");
    registry.reserve("a", key.clone(), "./notes/a.md").unwrap();
    assert_eq!(registry.take_pending("a").as_deref(), Some("./notes/a.md"));
    assert_eq!(registry.take_pending("a"), None);
    assert_eq!(registry.directory("a"), None);
    assert!(!registry.owns("a", &key));
    assert_eq!(registry.reserve("b", key.clone(), "notes/a.md"), Err("a".into()));
    assert!(!registry.is_empty("a"));
    registry.unbind("a", false);
    registry.reserve("b", key.clone(), "notes/a.md").unwrap();
    registry
      .bind("b", key.clone(), "notes/a.md", || Some(()))
      .unwrap();
    assert_eq!(registry.directory("b"), Some("notes".into()));
    assert_eq!(registry.owner(&key).as_deref(), Some("b"));
  }

  #[test]
  fn switching_releases_only_the_previous_watcher_and_directory() {
    let registry = WindowRegistry::default();
    let a = Rc::new(());
    let b = Rc::new(());
    let first = PathBuf::from("one/a.md");
    let second = PathBuf::from("two/b.md");
    registry
      .bind("main", first.clone(), "./one/a.md", || Some(a.clone()))
      .unwrap();
    registry
      .bind("main", first.clone(), "./one/a.md", || panic!("重复监听"))
      .unwrap();
    assert_eq!(Rc::strong_count(&a), 2);
    registry
      .bind("main", second.clone(), "two/b.md", || Some(b.clone()))
      .unwrap();
    assert_eq!(Rc::strong_count(&a), 1);
    assert_eq!(registry.directory("main"), Some("two".into()));
    registry
      .bind("other", first.clone(), "one/a.md", || Some(a.clone()))
      .unwrap();
    assert!(!registry.owns("other", &second));
    assert_eq!(
      registry.bind("main", first.clone(), "one/a.md", || panic!("抢占监听")),
      Err("other".into())
    );
    assert!(registry.owns("main", &second));
    registry.unbind("main", true);
    assert_eq!(Rc::strong_count(&b), 1);
    assert_eq!(registry.directory("main"), None);
    assert_eq!(registry.owner(&second), None);
    assert_eq!(registry.directory("other"), Some("one".into()));
    registry.unbind("other", false);
    registry.unbind("other", false);
    assert_eq!(Rc::strong_count(&a), 1);
    assert!(registry.is_empty("other"));
    registry.reserve("new", first, "one/a.md").unwrap();
  }

  #[test]
  fn save_claim_blocks_open_and_bind_until_released() {
    let registry = WindowRegistry::<()>::default();
    let key = PathBuf::from("new.md");
    let claim = registry.claim_write("main", key.clone()).unwrap();
    assert_eq!(
      registry.reserve("other", key.clone(), "new.md"),
      Err("main".into())
    );
    assert_eq!(
      registry.bind("other", key.clone(), "new.md", || None),
      Err("main".into())
    );
    assert_eq!(registry.directory("main"), None);
    drop(claim);
    registry.reserve("other", key, "new.md").unwrap();
  }

  #[test]
  fn opening_during_watcher_creation_does_not_steal_the_path() {
    let registry = WindowRegistry::<()>::default();
    let key = PathBuf::from("a.md");
    let result = registry.bind("main", key.clone(), "a.md", || {
      registry.reserve("other", key.clone(), "a.md").unwrap();
      Some(())
    });
    assert_eq!(result, Err("other".into()));
    assert_eq!(registry.owner(&key).as_deref(), Some("other"));
    assert!(registry.is_empty("main"));
  }
}
