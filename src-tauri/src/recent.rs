//! 最近開いたプロジェクト（アプリのデータ領域の recent.json）。
//! 起動の引数が無いときに最後のプロジェクトを開き、「プロジェクトを開く」の一覧に出す。

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// 覚えておく数。
pub const MAX_RECENT: usize = 12;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Recent {
    pub path: String,
    /// 最後に開いた時刻（UNIX 秒）
    pub opened: u64,
}

/// 開いたプロジェクトを先頭に足す。同じパスは1つにまとめ、上限を超えた古いものは落とす。
pub fn push(mut list: Vec<Recent>, path: &str, now: u64) -> Vec<Recent> {
    list.retain(|r| r.path != path);
    list.insert(
        0,
        Recent {
            path: path.to_string(),
            opened: now,
        },
    );
    list.truncate(MAX_RECENT);
    list
}

/// 一覧から外す（画面の「一覧から消す」。フォルダ自体には触らない）。
pub fn remove(mut list: Vec<Recent>, path: &str) -> Vec<Recent> {
    list.retain(|r| r.path != path);
    list
}

/// 一覧の中で、いまもフォルダとして在る最初のもの（最後に開いたプロジェクト）。
pub fn last_existing(list: &[Recent]) -> Option<PathBuf> {
    list.iter()
        .map(|r| PathBuf::from(&r.path))
        .find(|p| p.is_dir())
}

pub fn load(file: &Path) -> Vec<Recent> {
    std::fs::read_to_string(file)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

pub fn save(file: &Path, list: &[Recent]) -> std::io::Result<()> {
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = file.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_string_pretty(list)?)?;
    std::fs::rename(tmp, file)
}

pub fn file_in(app_data: &Path) -> PathBuf {
    app_data.join("recent.json")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paths(l: &[Recent]) -> Vec<&str> {
        l.iter().map(|r| r.path.as_str()).collect()
    }

    #[test]
    fn newest_first_without_duplicates_and_capped() {
        let mut l = Vec::new();
        for (i, p) in ["/a", "/b", "/c", "/a"].iter().enumerate() {
            l = push(l, p, i as u64);
        }
        assert_eq!(paths(&l), vec!["/a", "/c", "/b"]);
        assert_eq!(l[0].opened, 3);
        for i in 0..20 {
            l = push(l, &format!("/p{i}"), 100 + i);
        }
        assert_eq!(l.len(), MAX_RECENT);
        assert_eq!(l[0].path, "/p19");
        assert_eq!(paths(&remove(l, "/p19"))[0], "/p18");
    }

    #[test]
    fn last_existing_skips_folders_that_are_gone_and_the_file_round_trips() {
        let d = tempfile::tempdir().unwrap();
        let here = d.path().join("proj");
        std::fs::create_dir(&here).unwrap();
        let l = push(
            push(Vec::new(), here.to_str().unwrap(), 1),
            "/no/such/dir",
            2,
        );
        assert_eq!(last_existing(&l), Some(here.clone()));
        assert_eq!(last_existing(&[]), None);
        let f = file_in(d.path());
        save(&f, &l).unwrap();
        assert_eq!(load(&f), l);
        // 壊れたファイルは空として扱う
        std::fs::write(&f, "{").unwrap();
        assert!(load(&f).is_empty());
    }
}
