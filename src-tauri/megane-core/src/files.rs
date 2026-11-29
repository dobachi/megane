//! `list_files`（T-01, FR-01）: プロジェクトのファイルと言語を列挙する。
//!
//! `.gitignore` に従い、隠しファイルは含めない。出力は共通形式（DESIGN §4.1）の一覧。

use crate::lang;
use crate::paths::{resolve_in_root, to_rel};
use crate::tools::{Context, ToolError};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

const DEFAULT_LIMIT: usize = 500;
const MAX_LIMIT: usize = 5000;

/// 道具の入口。入力は `{ path?, limit?, cursor? }`。
pub fn list_files_tool(ctx: &Context, input: &Value) -> Result<Value, ToolError> {
    let path = input.get("path").and_then(Value::as_str).unwrap_or("");
    let limit = match input.get("limit") {
        None => DEFAULT_LIMIT,
        Some(v) => v
            .as_u64()
            .filter(|n| (1..=MAX_LIMIT as u64).contains(n))
            .ok_or_else(|| ToolError::invalid_input(format!("limit は 1〜{MAX_LIMIT}")))?
            as usize,
    };
    let offset = match input.get("cursor").and_then(Value::as_str) {
        None => 0,
        Some(c) => c
            .parse::<usize>()
            .map_err(|_| ToolError::invalid_input("cursor が不正"))?,
    };

    let base = resolve_in_root(&ctx.root, path)?;
    if !base.is_dir() {
        return Err(ToolError::new(
            "not_found",
            format!("{path} はディレクトリではない"),
        ));
    }
    let mut all: Vec<String> = ignore::WalkBuilder::new(&base)
        .hidden(true)
        .git_ignore(true)
        .require_git(false)
        .build()
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_some_and(|t| t.is_file()))
        .filter_map(|e| to_rel(&ctx.root, e.path()))
        .collect();
    all.sort();

    let total = all.len();
    let end = (offset + limit).min(total);
    let items: Vec<Value> = all
        .get(offset.min(total)..end)
        .unwrap_or(&[])
        .iter()
        .map(|p| json!({ "path": p, "lang": lang::detect(std::path::Path::new(p)) }))
        .collect();
    let next_cursor = (end < total).then(|| end.to_string());
    Ok(json!({
        "items": items,
        "total": total,
        "next_cursor": next_cursor,
        "complete": true,
        "omitted": 0,
    }))
}

/// `base` 以下のファイルを、ルートからの相対パス（`/` 区切り、昇順）で返す。
/// `.gitignore` に従い、隠しファイルは含めない。
pub fn walk_files(root: &Path, base: &Path) -> Vec<String> {
    let mut all: Vec<String> = ignore::WalkBuilder::new(base)
        .hidden(true)
        .git_ignore(true)
        .require_git(false)
        .build()
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_some_and(|t| t.is_file()))
        .filter_map(|e| to_rel(root, e.path()))
        .collect();
    all.sort();
    all
}

/// 読み込むテキストの上限（2MB）。これを超えるファイルは解析しない。
pub const MAX_TEXT_BYTES: u64 = 2 * 1024 * 1024;

/// ルートからの相対パスのファイルをテキストとして読む。大きすぎる・テキストでないものは失敗にする。
pub fn read_text(ctx: &Context, rel: &str) -> Result<(PathBuf, String), ToolError> {
    let abs = resolve_in_root(&ctx.root, rel)?;
    let meta = std::fs::metadata(&abs)
        .map_err(|_| ToolError::new("not_found", format!("{rel} が見つからない")))?;
    if !meta.is_file() {
        return Err(ToolError::new(
            "not_found",
            format!("{rel} はファイルではない"),
        ));
    }
    if meta.len() > MAX_TEXT_BYTES {
        return Err(ToolError::new(
            "too_large",
            format!("{rel} は大きすぎる（2MB 超）"),
        ));
    }
    let bytes = std::fs::read(&abs).map_err(|e| ToolError::new("io_error", e.to_string()))?;
    let text = String::from_utf8(bytes)
        .map_err(|_| ToolError::new("not_text", format!("{rel} は UTF-8 のテキストではない")))?;
    Ok((abs, text))
}

/// テキストを壊さずに書き込む: 同じフォルダの一時ファイルに書いてから置き換える（FR-02）。
/// 書き込み先はルートの内側で、既存のファイルに限る（新しいファイルは作らない）。
pub fn write_text_atomic(ctx: &Context, rel: &str, text: &str) -> Result<(), ToolError> {
    let abs = resolve_in_root(&ctx.root, rel)?;
    if !abs.is_file() {
        return Err(ToolError::new(
            "not_found",
            format!("{rel} は既存のファイルではない"),
        ));
    }
    let dir = abs
        .parent()
        .ok_or_else(|| ToolError::new("io_error", "親フォルダが無い"))?;
    let name = abs
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let tmp = dir.join(format!(".{name}.megane-tmp"));
    let io = |e: std::io::Error| ToolError::new("io_error", e.to_string());
    std::fs::write(&tmp, text).map_err(io)?;
    if let Ok(meta) = std::fs::metadata(&abs) {
        let _ = std::fs::set_permissions(&tmp, meta.permissions());
    }
    std::fs::rename(&tmp, &abs).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        io(e)
    })
}

/// 1つのファイルの指紋（更新時刻とサイズ）。無ければ None。外での変更を見つけるのに使う（自動反映）。
pub fn file_stamp(root: &Path, rel: &str) -> Option<String> {
    let abs = resolve_in_root(root, rel).ok()?;
    let meta = std::fs::metadata(abs).ok()?;
    let t = meta
        .modified()
        .ok()
        .and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    Some(format!("{t}-{}", meta.len()))
}

/// プロジェクト全体の指紋。一覧に出すファイル（.gitignore・隠しを除く）の名前・更新時刻・サイズから作る。
/// 足す・消す・書き換えるのどれでも変わる。中身は読まないので、数千ファイルでも軽い。
pub fn project_stamp(root: &Path) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    let files = walk_files(root, root);
    files.len().hash(&mut h);
    for rel in &files {
        rel.hash(&mut h);
        file_stamp(root, rel).hash(&mut h);
    }
    format!("{:016x}", h.finish())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn stamps_change_when_files_are_added_edited_or_removed_but_not_for_ignored_ones() {
        let dir = project();
        let r = dir.path();
        let s0 = project_stamp(r);
        assert_eq!(project_stamp(r), s0, "変えていなければ同じ");
        // .gitignore で除いたもの・隠しファイルは一覧に出ないので、指紋も変わらない
        fs::write(r.join("build/new.o"), "x").unwrap();
        fs::write(r.join(".env"), "SECRET=2").unwrap();
        assert_eq!(project_stamp(r), s0);
        let f0 = file_stamp(r, "README.md").unwrap();
        fs::write(r.join("README.md"), "# changed").unwrap();
        let s1 = project_stamp(r);
        assert_ne!(s1, s0, "書き換え");
        assert_ne!(file_stamp(r, "README.md").unwrap(), f0);
        fs::write(r.join("src/new.py"), "").unwrap();
        let s2 = project_stamp(r);
        assert_ne!(s2, s1, "追加");
        fs::remove_file(r.join("src/new.py")).unwrap();
        assert_ne!(project_stamp(r), s2, "削除");
        assert_eq!(file_stamp(r, "nope.txt"), None);
        assert_eq!(file_stamp(r, "../outside"), None);
    }

    fn project() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();
        fs::create_dir_all(r.join("src")).unwrap();
        fs::create_dir_all(r.join("build")).unwrap();
        fs::write(r.join("src/app.py"), "print(1)").unwrap();
        fs::write(r.join("src/lib.rs"), "fn main() {}").unwrap();
        fs::write(r.join("README.md"), "# x").unwrap();
        fs::write(r.join("build/out.o"), "bin").unwrap();
        fs::write(r.join(".env"), "SECRET=1").unwrap();
        fs::write(r.join(".gitignore"), "build/\n").unwrap();
        dir
    }

    fn call(dir: &tempfile::TempDir, input: Value) -> Result<Value, ToolError> {
        let ctx = Context::new(dir.path().to_path_buf());
        list_files_tool(&ctx, &input)
    }

    fn paths(v: &Value) -> Vec<String> {
        v["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["path"].as_str().unwrap().to_string())
            .collect()
    }

    #[test]
    fn lists_files_with_languages_respecting_gitignore_and_hidden() {
        let dir = project();
        let out = call(&dir, json!({})).unwrap();
        assert_eq!(paths(&out), vec!["README.md", "src/app.py", "src/lib.rs"]);
        assert_eq!(out["items"][1]["lang"], "python");
        assert_eq!(out["items"][0]["lang"], Value::Null);
        assert_eq!(out["total"], 3);
        assert_eq!(out["complete"], true);
        assert_eq!(out["next_cursor"], Value::Null);
    }

    #[test]
    fn paginates_with_limit_and_cursor() {
        let dir = project();
        let first = call(&dir, json!({"limit": 2})).unwrap();
        assert_eq!(paths(&first), vec!["README.md", "src/app.py"]);
        assert_eq!(first["next_cursor"], "2");
        let second = call(&dir, json!({"limit": 2, "cursor": "2"})).unwrap();
        assert_eq!(paths(&second), vec!["src/lib.rs"]);
        assert_eq!(second["next_cursor"], Value::Null);
    }

    #[test]
    fn subdirectory_paths_stay_relative_to_root() {
        let dir = project();
        let out = call(&dir, json!({"path": "src"})).unwrap();
        assert_eq!(paths(&out), vec!["src/app.py", "src/lib.rs"]);
    }

    #[test]
    fn rejects_outside_root_and_bad_input() {
        let dir = project();
        assert_eq!(
            call(&dir, json!({"path": "../"})).unwrap_err().code,
            "outside_root"
        );
        assert_eq!(
            call(&dir, json!({"limit": 0})).unwrap_err().code,
            "invalid_input"
        );
        assert_eq!(
            call(&dir, json!({"cursor": "x"})).unwrap_err().code,
            "invalid_input"
        );
        assert_eq!(
            call(&dir, json!({"path": "README.md"})).unwrap_err().code,
            "not_found"
        );
    }

    #[test]
    fn write_text_atomic_replaces_content_and_leaves_no_temp_file() {
        let dir = project();
        let ctx = Context::new(dir.path().to_path_buf());
        write_text_atomic(&ctx, "src/app.py", "print(2)\n").unwrap();
        assert_eq!(
            fs::read_to_string(dir.path().join("src/app.py")).unwrap(),
            "print(2)\n"
        );
        let leftovers: Vec<_> = fs::read_dir(dir.path().join("src"))
            .unwrap()
            .filter_map(Result::ok)
            .filter(|e| e.file_name().to_string_lossy().contains("megane-tmp"))
            .collect();
        assert!(leftovers.is_empty());
    }

    #[test]
    fn write_text_atomic_refuses_new_files_and_outside_root() {
        let dir = project();
        let ctx = Context::new(dir.path().to_path_buf());
        assert_eq!(
            write_text_atomic(&ctx, "new.py", "x").unwrap_err().code,
            "not_found"
        );
        assert_eq!(
            write_text_atomic(&ctx, "../evil.py", "x").unwrap_err().code,
            "outside_root"
        );
        assert!(!dir.path().join("new.py").exists());
    }

    #[test]
    fn cursor_past_the_end_returns_empty() {
        let dir = project();
        let out = call(&dir, json!({"cursor": "99"})).unwrap();
        assert!(paths(&out).is_empty());
        assert_eq!(out["total"], 3);
    }
}
