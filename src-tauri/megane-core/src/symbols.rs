//! `get_outline`（T-03, FR-03）と `search_symbols`（T-08, FR-08）。構文層の結果を使う。
//!
//! 解析結果はファイルの更新時刻とサイズをキーにキャッシュし、変わったファイルだけを解析し直す。
//! どちらの結果も構文から得たものなので `precision: "syntactic"` を付ける（NFR-11）。

use crate::files::{read_text, walk_files, MAX_TEXT_BYTES};
use crate::lang;
use crate::syntax::facts::{extract, Facts};
use crate::syntax::outline::Symbol;
use crate::tools::{Context, ToolError};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

type Entry = (Option<SystemTime>, u64, Arc<Facts>);

/// ファイルごとの構文上の事実（アウトライン・呼び出し・継承）のキャッシュ（キーはルートからの相対パス）。
#[derive(Debug, Default)]
pub struct OutlineCache {
    entries: Mutex<HashMap<String, Entry>>,
}

impl OutlineCache {
    /// キャッシュが新しければそれを、古ければ解析し直して返す。対象外の言語なら空。
    pub fn get(&self, ctx: &Context, rel: &str) -> Result<Arc<Facts>, ToolError> {
        let Some(lang) = lang::detect(Path::new(rel)) else {
            return Ok(Arc::new(Facts::default()));
        };
        let abs = crate::paths::resolve_in_root(&ctx.root, rel)?;
        let meta = std::fs::metadata(&abs)
            .map_err(|_| ToolError::new("not_found", format!("{rel} が見つからない")))?;
        let stamp = (meta.modified().ok(), meta.len());
        if let Some((m, len, syms)) = self.entries.lock().unwrap().get(rel) {
            if (*m, *len) == stamp {
                return Ok(syms.clone());
            }
        }
        let (_, text) = read_text(ctx, rel)?;
        let syms = Arc::new(extract(lang, &text).unwrap_or_default());
        self.entries
            .lock()
            .unwrap()
            .insert(rel.to_string(), (stamp.0, stamp.1, syms.clone()));
        Ok(syms)
    }
}

fn symbol_json(s: &Symbol) -> Value {
    json!({
        "id": s.id,
        "name": s.name,
        "kind": s.kind,
        "range": s.range,
        "name_range": s.name_range,
        "parent": s.parent,
        "depth": s.depth,
        "precision": "syntactic",
    })
}

/// 入力 `{ path }`。ファイルのアウトラインを返す。
pub fn get_outline_tool(ctx: &Context, input: &Value) -> Result<Value, ToolError> {
    let path = input
        .get("path")
        .and_then(Value::as_str)
        .ok_or_else(|| ToolError::invalid_input("path を指定する"))?;
    let lang = lang::detect(Path::new(path)).ok_or_else(|| {
        ToolError::new("unsupported_language", format!("{path} は対象言語ではない"))
            .with_alternatives(&["read_code", "search_text"])
    })?;
    let facts = ctx.cache.get(ctx, path)?;
    let syms = &facts.symbols;
    Ok(json!({
        "path": path,
        "lang": lang,
        "items": syms.iter().map(symbol_json).collect::<Vec<_>>(),
        "total": syms.len(),
        "next_cursor": null,
        "complete": true,
        "omitted": 0,
    }))
}

/// 一致の強さ。小さいほど強い。一致しなければ None。
fn rank(name: &str, query_lower: &str) -> Option<u8> {
    let n = name.to_lowercase();
    if n == query_lower {
        Some(0)
    } else if n.starts_with(query_lower) {
        Some(1)
    } else if n.contains(query_lower) {
        Some(2)
    } else {
        None
    }
}

/// 入力 `{ query, kinds?, limit? }`。ワークスペースのシンボルを名前で探す。
pub fn search_symbols_tool(ctx: &Context, input: &Value) -> Result<Value, ToolError> {
    let query = input
        .get("query")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|q| !q.is_empty())
        .ok_or_else(|| ToolError::invalid_input("query を指定する"))?;
    let limit = match input.get("limit") {
        None => 50,
        Some(v) => {
            v.as_u64()
                .filter(|n| (1..=500).contains(n))
                .ok_or_else(|| ToolError::invalid_input("limit は 1〜500"))? as usize
        }
    };
    let kinds: Option<Vec<&str>> = input
        .get("kinds")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).collect());
    let q = query.to_lowercase();

    let mut hits: Vec<(u8, usize, String, Value)> = Vec::new();
    let mut skipped = 0usize;
    for rel in walk_files(&ctx.root, &ctx.root) {
        if lang::detect(Path::new(&rel)).is_none() {
            continue;
        }
        let too_big =
            std::fs::metadata(ctx.root.join(&rel)).map_or(true, |m| m.len() > MAX_TEXT_BYTES);
        let Ok(facts) = (if too_big {
            Err(())
        } else {
            ctx.cache.get(ctx, &rel).map_err(|_| ())
        }) else {
            skipped += 1;
            continue;
        };
        let syms = &facts.symbols;
        for s in syms.iter() {
            if kinds.as_ref().is_some_and(|k| !k.contains(&s.kind)) {
                continue;
            }
            let Some(r) = rank(&s.name, &q) else { continue };
            let container = s.parent.map(|p| syms[p].name.clone());
            let item = json!({
                "name": s.name,
                "kind": s.kind,
                "path": rel,
                "range": s.range,
                "name_range": s.name_range,
                "container": container,
                "precision": "syntactic",
            });
            hits.push((r, s.name.chars().count(), rel.clone(), item));
        }
    }
    hits.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)).then(a.2.cmp(&b.2)));
    let total = hits.len();
    let items: Vec<Value> = hits.into_iter().take(limit).map(|h| h.3).collect();
    Ok(json!({
        "items": items,
        "total": total,
        "next_cursor": null,
        "complete": skipped == 0,
        "omitted": total.saturating_sub(limit) + skipped,
    }))
}

/// ワークスペースの対象言語のファイルすべての事実（大きすぎる・読めないファイルは数だけ返す）。
pub fn all_facts(ctx: &Context) -> (Vec<(String, Arc<Facts>)>, usize) {
    let mut out = Vec::new();
    let mut skipped = 0;
    for rel in walk_files(&ctx.root, &ctx.root) {
        if lang::detect(Path::new(&rel)).is_none() {
            continue;
        }
        let too_big =
            std::fs::metadata(ctx.root.join(&rel)).map_or(true, |m| m.len() > MAX_TEXT_BYTES);
        match (too_big, ctx.cache.get(ctx, &rel)) {
            (false, Ok(f)) => out.push((rel, f)),
            _ => skipped += 1,
        }
    }
    (out, skipped)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn project() -> (tempfile::TempDir, Context) {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();
        fs::create_dir_all(r.join("pay")).unwrap();
        fs::write(
            r.join("pay/service.py"),
            "class PaymentService:\n    def charge_card(self):\n        pass\n\ndef charge():\n    pass\n",
        )
        .unwrap();
        fs::write(
            r.join("Cart.java"),
            "class Cart { int charge() { return 0; } }\n",
        )
        .unwrap();
        fs::write(r.join("notes.md"), "charge\n").unwrap();
        let ctx = Context::new(r.to_path_buf());
        (dir, ctx)
    }

    #[test]
    fn get_outline_returns_nested_symbols_with_precision() {
        let (_d, ctx) = project();
        let out = get_outline_tool(&ctx, &json!({"path": "pay/service.py"})).unwrap();
        assert_eq!(out["lang"], "python");
        assert_eq!(out["total"], 3);
        assert_eq!(out["items"][1]["name"], "charge_card");
        assert_eq!(out["items"][1]["kind"], "method");
        assert_eq!(out["items"][1]["parent"], 0);
        assert_eq!(out["items"][1]["precision"], "syntactic");
        assert_eq!(out["items"][1]["name_range"]["start"]["line"], 2);
    }

    #[test]
    fn get_outline_rejects_unsupported_and_outside() {
        let (_d, ctx) = project();
        let e = get_outline_tool(&ctx, &json!({"path": "notes.md"})).unwrap_err();
        assert_eq!(e.code, "unsupported_language");
        assert!(e.alternatives.contains(&"read_code".to_string()));
        let e = get_outline_tool(&ctx, &json!({"path": "../x.py"})).unwrap_err();
        assert_eq!(e.code, "outside_root");
        assert_eq!(
            get_outline_tool(&ctx, &json!({})).unwrap_err().code,
            "invalid_input"
        );
    }

    #[test]
    fn search_ranks_exact_then_prefix_then_contains() {
        let (_d, ctx) = project();
        let out = search_symbols_tool(&ctx, &json!({"query": "CHARGE"})).unwrap();
        let names: Vec<_> = out["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["name"].as_str().unwrap().to_string())
            .collect();
        // 完全一致（2件、パス順）→ 前方一致
        assert_eq!(names, vec!["charge", "charge", "charge_card"]);
        assert_eq!(out["items"][0]["path"], "Cart.java");
        assert_eq!(out["items"][0]["container"], "Cart");
        assert_eq!(out["complete"], true);
    }

    #[test]
    fn search_filters_by_kind_and_limits() {
        let (_d, ctx) = project();
        let out = search_symbols_tool(&ctx, &json!({"query": "a", "kinds": ["class"]})).unwrap();
        let names: Vec<_> = out["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["name"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(names, vec!["Cart", "PaymentService"]);
        let out = search_symbols_tool(&ctx, &json!({"query": "charge", "limit": 1})).unwrap();
        assert_eq!(out["items"].as_array().unwrap().len(), 1);
        assert_eq!(out["omitted"], 2);
        assert_eq!(
            search_symbols_tool(&ctx, &json!({"query": "  "}))
                .unwrap_err()
                .code,
            "invalid_input"
        );
    }

    #[test]
    fn cache_is_refreshed_when_the_file_changes() {
        let (dir, ctx) = project();
        let first = ctx.cache.get(&ctx, "pay/service.py").unwrap();
        let again = ctx.cache.get(&ctx, "pay/service.py").unwrap();
        assert!(
            Arc::ptr_eq(&first, &again),
            "変わっていなければキャッシュを使う"
        );
        fs::write(dir.path().join("pay/service.py"), "def only():\n    pass\n").unwrap();
        let after = ctx.cache.get(&ctx, "pay/service.py").unwrap();
        assert_eq!(after.symbols.len(), 1);
        assert_eq!(after.symbols[0].name, "only");
    }
}
