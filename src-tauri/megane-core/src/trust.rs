//! 信頼の保存（D-27, NFR-14）: プロジェクトごとの信頼を、リポジトリの外のファイルに保存する。
//!
//! リポジトリの中に置くと、悪意あるリポジトリが「信頼済み」を同梱できるため。
//! キーはプロジェクトのルートの正規化した絶対パス。付与は GUI のネイティブ確認を経て行う（呼ぶ側の責任）。

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entry {
    /// 付与した時刻（UNIX 秒）
    pub granted_at: u64,
}

#[derive(Debug)]
pub struct TrustStore {
    file: PathBuf,
    map: BTreeMap<String, Entry>,
}

fn key(root: &Path) -> String {
    root.canonicalize()
        .unwrap_or_else(|_| root.to_path_buf())
        .to_string_lossy()
        .into_owned()
}

impl TrustStore {
    /// 保存先のファイルを読む。無い・壊れているときは空（＝すべて未信頼）にする。
    pub fn open(file: PathBuf) -> Self {
        let map = fs::read_to_string(&file)
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default();
        Self { file, map }
    }

    pub fn is_trusted(&self, root: &Path) -> bool {
        self.map.contains_key(&key(root))
    }

    pub fn grant(&mut self, root: &Path, now: u64) -> std::io::Result<()> {
        self.map.insert(key(root), Entry { granted_at: now });
        self.save()
    }

    pub fn revoke(&mut self, root: &Path) -> std::io::Result<()> {
        self.map.remove(&key(root));
        self.save()
    }

    fn save(&self) -> std::io::Result<()> {
        if let Some(dir) = self.file.parent() {
            fs::create_dir_all(dir)?;
        }
        let tmp = self.file.with_extension("tmp");
        fs::write(&tmp, serde_json::to_string_pretty(&self.map)?)?;
        fs::rename(&tmp, &self.file)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_is_untrusted_and_grant_persists() {
        let app = tempfile::tempdir().unwrap();
        let proj = tempfile::tempdir().unwrap();
        let file = app.path().join("sub/trust.json");
        let mut s = TrustStore::open(file.clone());
        assert!(!s.is_trusted(proj.path()));
        s.grant(proj.path(), 100).unwrap();
        assert!(s.is_trusted(proj.path()));
        let reopened = TrustStore::open(file.clone());
        assert!(reopened.is_trusted(proj.path()), "再起動後も残る");
        let mut again = reopened;
        again.revoke(proj.path()).unwrap();
        assert!(!TrustStore::open(file).is_trusted(proj.path()));
    }

    #[test]
    fn different_spellings_of_the_same_root_share_trust() {
        let app = tempfile::tempdir().unwrap();
        let proj = tempfile::tempdir().unwrap();
        fs::create_dir_all(proj.path().join("a")).unwrap();
        let mut s = TrustStore::open(app.path().join("t.json"));
        s.grant(proj.path(), 1).unwrap();
        assert!(s.is_trusted(&proj.path().join("a/..")));
    }

    #[test]
    fn corrupt_file_means_untrusted() {
        let app = tempfile::tempdir().unwrap();
        let proj = tempfile::tempdir().unwrap();
        let file = app.path().join("t.json");
        fs::write(&file, "{not json").unwrap();
        assert!(!TrustStore::open(file).is_trusted(proj.path()));
    }

    #[test]
    fn trust_inside_the_repository_is_not_read() {
        // リポジトリ内に置かれた偽の信頼ファイルは、保存先が違うので効かない
        let app = tempfile::tempdir().unwrap();
        let proj = tempfile::tempdir().unwrap();
        fs::create_dir_all(proj.path().join(".megane")).unwrap();
        fs::write(
            proj.path().join(".megane/trust.json"),
            format!("{{\"{}\":{{\"granted_at\":1}}}}", key(proj.path())),
        )
        .unwrap();
        assert!(!TrustStore::open(app.path().join("trust.json")).is_trusted(proj.path()));
    }
}
