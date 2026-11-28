//! `read_code`（T-02, FR-02）と `search_text`（T-09, FR-21）。
//!
//! どちらもコードの本文を返すので、本文を返した範囲（`content_ranges`）と、その内容のハッシュを添える。
//! AI の引用の出どころの照合（FR-36, C-23）は、この範囲だけを相手にする。

use crate::files::{read_text, walk_files, MAX_TEXT_BYTES};
use crate::lang;
use crate::tools::{Context, ToolError};
use serde_json::{json, Value};
use std::path::Path;

const DEFAULT_MAX_LINES: usize = 400;
const MAX_LINE_CHARS: usize = 300;

/// 内容のハッシュ（FNV-1a 64bit の16進）。出どころの照合で「その後に変わったか」を見るのに使う。
pub fn content_hash(s: &str) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in s.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{h:016x}")
}

fn line_arg(input: &Value, key: &str) -> Result<Option<usize>, ToolError> {
    match input.get(key) {
        None => Ok(None),
        Some(v) => v
            .as_u64()
            .filter(|n| *n >= 1)
            .map(|n| Some(n as usize))
            .ok_or_else(|| ToolError::invalid_input(format!("{key} は1以上の整数"))),
    }
}

/// 入力 `{ path, start_line?, end_line? }`。指定範囲を行番号付きで返す（既定は先頭から 400 行）。
pub fn read_code_tool(ctx: &Context, input: &Value) -> Result<Value, ToolError> {
    let path = input
        .get("path")
        .and_then(Value::as_str)
        .ok_or_else(|| ToolError::invalid_input("path を指定する"))?;
    let (_, text) = read_text(ctx, path)?;
    let lines: Vec<&str> = text.lines().collect();
    let total = lines.len();
    let start = line_arg(input, "start_line")?.unwrap_or(1);
    let end = line_arg(input, "end_line")?.unwrap_or(start + DEFAULT_MAX_LINES - 1);
    if end < start {
        return Err(ToolError::invalid_input("end_line は start_line 以上"));
    }
    if total == 0 || start > total {
        return Ok(
            json!({ "path": path, "lang": lang::detect(Path::new(path)), "start_line": start, "end_line": start - 1, "total_lines": total, "text": "", "content_ranges": [] }),
        );
    }
    let end = end.min(total).min(start + 1999); // 1回で最大 2000 行
    let body = lines[start - 1..end].join("\n");
    let width = end.to_string().len();
    let numbered: Vec<String> = (start..=end)
        .zip(&lines[start - 1..end])
        .map(|(n, l)| format!("{n:>width$}| {l}"))
        .collect();
    Ok(json!({
        "path": path,
        "lang": lang::detect(Path::new(path)),
        "start_line": start,
        "end_line": end,
        "total_lines": total,
        "text": numbered.join("\n"),
        "content_ranges": [{ "path": path, "start_line": start, "end_line": end, "hash": content_hash(&body) }],
        "truncated": end < total,
    }))
}

fn clip(line: &str) -> String {
    if line.chars().count() <= MAX_LINE_CHARS {
        line.to_string()
    } else {
        line.chars().take(MAX_LINE_CHARS).collect::<String>() + "…"
    }
}

/// 入力 `{ pattern, path?, case_insensitive?, limit? }`。正規表現でテキスト検索する（.gitignore に従う）。
pub fn search_text_tool(ctx: &Context, input: &Value) -> Result<Value, ToolError> {
    let pattern = input
        .get("pattern")
        .and_then(Value::as_str)
        .filter(|p| !p.is_empty())
        .ok_or_else(|| ToolError::invalid_input("pattern を指定する"))?;
    let ci = input
        .get("case_insensitive")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let re = regex_lite::RegexBuilder::new(pattern)
        .case_insensitive(ci)
        .build()
        .map_err(|e| ToolError::invalid_input(format!("正規表現が不正: {e}")))?;
    let limit = match input.get("limit") {
        None => 200,
        Some(v) => {
            v.as_u64()
                .filter(|n| (1..=5000).contains(n))
                .ok_or_else(|| ToolError::invalid_input("limit は 1〜5000"))? as usize
        }
    };
    let base_rel = input.get("path").and_then(Value::as_str).unwrap_or("");
    let base = crate::paths::resolve_in_root(&ctx.root, base_rel)?;
    let mut items = Vec::new();
    let mut ranges = Vec::new();
    let mut total = 0usize;
    for rel in walk_files(&ctx.root, &base) {
        let big = std::fs::metadata(ctx.root.join(&rel)).map_or(true, |m| m.len() > MAX_TEXT_BYTES);
        if big {
            continue;
        }
        let Ok((_, text)) = read_text(ctx, &rel) else {
            continue;
        }; // バイナリ等は黙って飛ばす
        for (i, line) in text.lines().enumerate() {
            let Some(m) = re.find(line) else { continue };
            total += 1;
            if items.len() >= limit {
                continue;
            }
            let col = line[..m.start()].chars().count() + 1;
            items.push(json!({ "path": rel, "line": i + 1, "col": col, "text": clip(line) }));
            ranges.push(json!({ "path": rel, "start_line": i + 1, "end_line": i + 1, "hash": content_hash(line) }));
        }
    }
    Ok(json!({
        "items": items,
        "total": total,
        "next_cursor": null,
        "complete": true,
        "omitted": total.saturating_sub(limit),
        "content_ranges": ranges,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn project() -> (tempfile::TempDir, Context) {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();
        fs::write(
            r.join("a.py"),
            "import os\n\ndef charge():\n    return os.environ['KEY']\n",
        )
        .unwrap();
        fs::write(r.join("b.rs"), "fn Charge() {}\n").unwrap();
        fs::write(r.join("bin.dat"), [0xff, 0xfe, 0x00, 0x43, 0x68]).unwrap();
        fs::write(r.join(".gitignore"), "ignored.py\n").unwrap();
        fs::write(r.join("ignored.py"), "def charge(): pass\n").unwrap();
        let ctx = Context::new(r.to_path_buf());
        (dir, ctx)
    }

    #[test]
    fn read_code_numbers_lines_and_reports_the_content_range() {
        let (_d, ctx) = project();
        let out = read_code_tool(
            &ctx,
            &json!({"path": "a.py", "start_line": 3, "end_line": 4}),
        )
        .unwrap();
        assert_eq!(
            out["text"],
            "3| def charge():\n4|     return os.environ['KEY']"
        );
        assert_eq!(out["total_lines"], 4);
        assert_eq!(out["truncated"], false);
        let r = &out["content_ranges"][0];
        assert_eq!(
            (r["start_line"].as_u64(), r["end_line"].as_u64()),
            (Some(3), Some(4))
        );
        assert_eq!(
            r["hash"],
            content_hash("def charge():\n    return os.environ['KEY']")
        );
    }

    #[test]
    fn read_code_clamps_and_validates_ranges() {
        let (_d, ctx) = project();
        let out = read_code_tool(
            &ctx,
            &json!({"path": "a.py", "start_line": 4, "end_line": 99}),
        )
        .unwrap();
        assert_eq!(out["end_line"], 4);
        let out = read_code_tool(&ctx, &json!({"path": "a.py", "start_line": 50})).unwrap();
        assert_eq!(out["text"], "");
        assert_eq!(out["content_ranges"].as_array().unwrap().len(), 0);
        assert_eq!(
            read_code_tool(
                &ctx,
                &json!({"path": "a.py", "start_line": 3, "end_line": 2})
            )
            .unwrap_err()
            .code,
            "invalid_input"
        );
        assert_eq!(
            read_code_tool(&ctx, &json!({"path": "bin.dat"}))
                .unwrap_err()
                .code,
            "not_text"
        );
        assert_eq!(
            read_code_tool(&ctx, &json!({"path": "../x"}))
                .unwrap_err()
                .code,
            "outside_root"
        );
    }

    #[test]
    fn search_text_finds_matches_respecting_gitignore_and_case() {
        let (_d, ctx) = project();
        let out = search_text_tool(&ctx, &json!({"pattern": "def charge|fn charge"})).unwrap();
        assert_eq!(out["total"], 1);
        assert_eq!(out["items"][0]["path"], "a.py");
        assert_eq!(out["items"][0]["line"], 3);
        assert_eq!(out["items"][0]["col"], 1);
        let out = search_text_tool(
            &ctx,
            &json!({"pattern": "fn charge", "case_insensitive": true}),
        )
        .unwrap();
        assert_eq!(out["items"][0]["path"], "b.rs");
        assert_eq!(out["content_ranges"][0]["start_line"], 1);
    }

    #[test]
    fn search_text_limits_and_validates() {
        let (_d, ctx) = project();
        let out = search_text_tool(&ctx, &json!({"pattern": "e", "limit": 1})).unwrap();
        assert_eq!(out["items"].as_array().unwrap().len(), 1);
        assert!(out["omitted"].as_u64().unwrap() >= 1);
        assert_eq!(
            search_text_tool(&ctx, &json!({"pattern": "("}))
                .unwrap_err()
                .code,
            "invalid_input"
        );
        assert_eq!(
            search_text_tool(&ctx, &json!({"pattern": "x", "path": "../"}))
                .unwrap_err()
                .code,
            "outside_root"
        );
    }

    #[test]
    fn hash_is_stable_and_sensitive() {
        assert_eq!(content_hash("abc"), content_hash("abc"));
        assert_ne!(content_hash("abc"), content_hash("abd"));
    }
}
