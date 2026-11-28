//! 状態ストア C-22 の骨格: プロジェクト内 `.megane/` に、ノート・ピン・台帳の内容を置く（D-18）。
//!
//! GUI と `megane mcp` の同時書き込みはファイルロックで排他する。信頼と確認の印はここに置かない
//! （アプリのデータ領域に置く。D-27）。M-0 ではディレクトリの用意と排他だけを持つ。

use std::fs::{self, File, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};

pub const STORE_DIR: &str = ".megane";
const LOCK_FILE: &str = ".lock";

pub struct StateStore {
    dir: PathBuf,
}

impl StateStore {
    /// プロジェクトのルートを受け取り、`.megane/` を用意する。
    pub fn open(root: &Path) -> io::Result<Self> {
        let dir = root.join(STORE_DIR);
        fs::create_dir_all(&dir)?;
        Ok(Self { dir })
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// 排他ロックを取ってから `f` を実行する。ロックは `f` の終了で外れる。
    pub fn with_lock<T>(&self, f: impl FnOnce(&Path) -> io::Result<T>) -> io::Result<T> {
        let lock = self.lock_file()?;
        lock.lock()?;
        let result = f(&self.dir);
        lock.unlock()?;
        result
    }

    /// ロックを待たずに取れるか試す。取れなければ `Ok(None)`。
    pub fn try_with_lock<T>(
        &self,
        f: impl FnOnce(&Path) -> io::Result<T>,
    ) -> io::Result<Option<T>> {
        let lock = self.lock_file()?;
        match lock.try_lock() {
            Ok(()) => {
                let result = f(&self.dir);
                lock.unlock()?;
                result.map(Some)
            }
            Err(fs::TryLockError::WouldBlock) => Ok(None),
            Err(fs::TryLockError::Error(e)) => Err(e),
        }
    }

    fn lock_file(&self) -> io::Result<File> {
        OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(self.dir.join(LOCK_FILE))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn open_creates_the_store_directory() {
        let root = tempfile::tempdir().unwrap();
        let store = StateStore::open(root.path()).unwrap();
        assert!(store.dir().is_dir());
        assert_eq!(store.dir(), root.path().join(".megane"));
    }

    #[test]
    fn with_lock_runs_and_returns_value() {
        let root = tempfile::tempdir().unwrap();
        let store = StateStore::open(root.path()).unwrap();
        let v = store
            .with_lock(|dir| {
                fs::write(dir.join("pins.json"), "[]")?;
                Ok(42)
            })
            .unwrap();
        assert_eq!(v, 42);
        assert!(root.path().join(".megane/pins.json").exists());
    }

    #[test]
    fn second_holder_cannot_take_the_lock_while_held() {
        let root = tempfile::tempdir().unwrap();
        let a = StateStore::open(root.path()).unwrap();
        let b = StateStore::open(root.path()).unwrap();
        let inner = a.with_lock(|_| b.try_with_lock(|_| Ok(()))).unwrap();
        assert!(
            inner.is_none(),
            "保持中に別のハンドルがロックを取れてはいけない"
        );
        assert_eq!(b.try_with_lock(|_| Ok(7)).unwrap(), Some(7));
    }
}
