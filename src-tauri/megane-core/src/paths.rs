//! パスの検査（C-01）。すべての道具はここを通してルートの外を拒否する（FR-14, DESIGN §10）。
//!
//! 字句的な正規化（`..` の解決）と、実在するパスの実体（シンボリックリンクの先）の両方で確かめる。

use crate::tools::ToolError;
use std::path::{Component, Path, PathBuf};

/// ルートからの相対パス（区切りは `/`）を受け取り、ルートの内側の絶対パスを返す。
///
/// - 絶対パス・ドライブ指定・ルートより上に出る `..` は拒否する
/// - 実在するなら実体（シンボリックリンクの先）もルートの内側かを確かめる
pub fn resolve_in_root(root: &Path, rel: &str) -> Result<PathBuf, ToolError> {
    let rel_path = Path::new(rel);
    let mut parts: Vec<&std::ffi::OsStr> = Vec::new();
    for comp in rel_path.components() {
        match comp {
            Component::Normal(p) => parts.push(p),
            Component::CurDir => {}
            Component::ParentDir => {
                if parts.pop().is_none() {
                    return Err(outside(rel));
                }
            }
            Component::RootDir | Component::Prefix(_) => return Err(outside(rel)),
        }
    }
    let mut joined = root.to_path_buf();
    for p in parts {
        joined.push(p);
    }
    if joined.exists() {
        let real_root = root.canonicalize().map_err(io_err)?;
        let real = joined.canonicalize().map_err(io_err)?;
        if !real.starts_with(&real_root) {
            return Err(outside(rel));
        }
    }
    Ok(joined)
}

/// ルートの内側の絶対パスを、ルートからの相対パス（区切りは `/`）に直す。
pub fn to_rel(root: &Path, abs: &Path) -> Option<String> {
    let rel = abs.strip_prefix(root).ok()?;
    let parts: Vec<String> = rel
        .components()
        .filter_map(|c| match c {
            Component::Normal(p) => Some(p.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect();
    Some(parts.join("/"))
}

fn outside(rel: &str) -> ToolError {
    ToolError::new(
        "outside_root",
        format!("{rel} はプロジェクトのルートの外を指す"),
    )
}

fn io_err(e: std::io::Error) -> ToolError {
    ToolError::new("io_error", e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_relative_path_is_joined() {
        let dir = tempfile::tempdir().unwrap();
        let p = resolve_in_root(dir.path(), "src/main.rs").unwrap();
        assert_eq!(p, dir.path().join("src").join("main.rs"));
    }

    #[test]
    fn dot_and_inner_parent_are_normalized() {
        let dir = tempfile::tempdir().unwrap();
        let p = resolve_in_root(dir.path(), "./a/../b/c").unwrap();
        assert_eq!(p, dir.path().join("b").join("c"));
    }

    #[test]
    fn escaping_parent_is_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let err = resolve_in_root(dir.path(), "a/../../etc/passwd").unwrap_err();
        assert_eq!(err.code, "outside_root");
    }

    #[test]
    fn absolute_path_is_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let abs = if cfg!(windows) {
            "C:\\Windows"
        } else {
            "/etc/passwd"
        };
        assert_eq!(
            resolve_in_root(dir.path(), abs).unwrap_err().code,
            "outside_root"
        );
    }

    #[test]
    fn empty_path_is_the_root() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(resolve_in_root(dir.path(), "").unwrap(), dir.path());
    }

    #[cfg(unix)]
    #[test]
    fn symlink_to_outside_is_rejected() {
        use std::fs;
        let root = tempfile::tempdir().unwrap();
        let outside_dir = tempfile::tempdir().unwrap();
        fs::write(outside_dir.path().join("secret.txt"), "x").unwrap();
        std::os::unix::fs::symlink(outside_dir.path(), root.path().join("link")).unwrap();
        let err = resolve_in_root(root.path(), "link/secret.txt").unwrap_err();
        assert_eq!(err.code, "outside_root");
    }

    #[test]
    fn to_rel_uses_forward_slashes() {
        let root = Path::new("/r");
        let abs = Path::new("/r").join("a").join("b.py");
        assert_eq!(to_rel(root, &abs).unwrap(), "a/b.py");
        assert!(to_rel(root, Path::new("/other/x")).is_none());
    }
}
