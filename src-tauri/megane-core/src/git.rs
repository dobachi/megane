//! git の読み取り（D-25）: `.git` のファイルを直接読み、ブランチと HEAD のコミットを得る。
//!
//! 外部の git コマンドは呼ばない。リポジトリの設定（fsmonitor・フック・フィルタなど）で
//! コマンドが実行されることを避けるため（PR-7）。worktree（`.git` がファイル）と packed-refs に対応する。

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Head {
    /// HEAD が指すコミット（まだコミットが無ければ None）
    pub commit: Option<String>,
    /// ブランチ名（detached なら None）
    pub branch: Option<String>,
}

fn is_hash(s: &str) -> bool {
    (s.len() == 40 || s.len() == 64) && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// `.git` の場所。worktree では `.git` が `gitdir: <path>` を書いたファイルになっている。
fn git_dir(root: &Path) -> Option<PathBuf> {
    let dot = root.join(".git");
    if dot.is_dir() {
        return Some(dot);
    }
    let text = fs::read_to_string(&dot).ok()?;
    let rel = text.lines().find_map(|l| l.strip_prefix("gitdir:"))?.trim();
    let p = Path::new(rel);
    Some(if p.is_absolute() {
        p.to_path_buf()
    } else {
        root.join(p)
    })
}

/// refs の置き場（worktree では commondir が指す共通の場所）。
fn common_dir(git: &Path) -> PathBuf {
    match fs::read_to_string(git.join("commondir")) {
        Ok(t) => {
            let p = Path::new(t.trim());
            if p.is_absolute() {
                p.to_path_buf()
            } else {
                git.join(p)
            }
        }
        Err(_) => git.to_path_buf(),
    }
}

fn read_ref(git: &Path, name: &str) -> Option<String> {
    for dir in [git.to_path_buf(), common_dir(git)] {
        if let Ok(t) = fs::read_to_string(dir.join(name)) {
            let h = t.trim();
            if is_hash(h) {
                return Some(h.to_string());
            }
        }
        if let Ok(packed) = fs::read_to_string(dir.join("packed-refs")) {
            for line in packed.lines() {
                if let Some((h, r)) = line.split_once(' ') {
                    if r.trim() == name && is_hash(h) {
                        return Some(h.to_string());
                    }
                }
            }
        }
    }
    None
}

/// HEAD を読む。git のリポジトリでなければ None。
pub fn read_head(root: &Path) -> Option<Head> {
    let git = git_dir(root)?;
    let head = fs::read_to_string(git.join("HEAD")).ok()?;
    let head = head.trim();
    if let Some(r) = head.strip_prefix("ref:") {
        let r = r.trim();
        let branch = r.strip_prefix("refs/heads/").unwrap_or(r).to_string();
        Some(Head {
            commit: read_ref(&git, r),
            branch: Some(branch),
        })
    } else if is_hash(head) {
        Some(Head {
            commit: Some(head.to_string()),
            branch: None,
        })
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "0123456789abcdef0123456789abcdef01234567";
    const B: &str = "89abcdef0123456789abcdef0123456789abcdef";

    fn repo() -> tempfile::TempDir {
        let d = tempfile::tempdir().unwrap();
        fs::create_dir_all(d.path().join(".git/refs/heads")).unwrap();
        d
    }

    #[test]
    fn branch_with_loose_ref() {
        let d = repo();
        fs::write(d.path().join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        fs::write(d.path().join(".git/refs/heads/main"), format!("{A}\n")).unwrap();
        assert_eq!(
            read_head(d.path()),
            Some(Head {
                commit: Some(A.into()),
                branch: Some("main".into())
            })
        );
    }

    #[test]
    fn branch_with_packed_ref_and_no_commits_yet() {
        let d = repo();
        fs::write(d.path().join(".git/HEAD"), "ref: refs/heads/feature/x\n").unwrap();
        fs::write(
            d.path().join(".git/packed-refs"),
            format!("# pack-refs\n{B} refs/heads/feature/x\n"),
        )
        .unwrap();
        assert_eq!(read_head(d.path()).unwrap().commit.as_deref(), Some(B));
        fs::write(d.path().join(".git/HEAD"), "ref: refs/heads/empty\n").unwrap();
        assert_eq!(
            read_head(d.path()),
            Some(Head {
                commit: None,
                branch: Some("empty".into())
            })
        );
    }

    #[test]
    fn detached_head() {
        let d = repo();
        fs::write(d.path().join(".git/HEAD"), format!("{A}\n")).unwrap();
        assert_eq!(
            read_head(d.path()),
            Some(Head {
                commit: Some(A.into()),
                branch: None
            })
        );
    }

    #[test]
    fn worktree_with_gitdir_file_and_commondir() {
        let main = repo();
        fs::write(main.path().join(".git/refs/heads/wt"), format!("{B}\n")).unwrap();
        let wtgit = main.path().join(".git/worktrees/wt");
        fs::create_dir_all(&wtgit).unwrap();
        fs::write(wtgit.join("HEAD"), "ref: refs/heads/wt\n").unwrap();
        fs::write(wtgit.join("commondir"), "../..\n").unwrap();
        let wt = tempfile::tempdir().unwrap();
        fs::write(
            wt.path().join(".git"),
            format!("gitdir: {}\n", wtgit.display()),
        )
        .unwrap();
        assert_eq!(read_head(wt.path()).unwrap().commit.as_deref(), Some(B));
    }

    #[test]
    fn not_a_repository_or_garbage() {
        let d = tempfile::tempdir().unwrap();
        assert_eq!(read_head(d.path()), None);
        let r = repo();
        fs::write(r.path().join(".git/HEAD"), "garbage").unwrap();
        assert_eq!(read_head(r.path()), None);
    }
}
