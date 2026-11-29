//! 構文推定の関係（FR-04〜FR-07, FR-17）: 定義・参照・呼び出し階層・型階層。
//!
//! 言語サーバが無いときの近似で、名前の一致で結びつける。結果にはすべて
//! `precision: "syntactic"` と、確信度（0〜1）と理由を付ける（NFR-11）。
//!
//! 確信度の付け方（同じ名前の定義が k 個あるとき）:
//! - 直接の呼び出し・参照: 0.9 / k（同じファイルの中なら +0.05、上限 0.95）
//! - 受け手や修飾つきの呼び出し（`obj.m()` など。受け手の型は解決できない）: 0.6 / k
//! - 定義が見つからない: 0.3（`unresolved` のノードにつなぐ）
//!
//! 名前の一致は、同じ言語の系統の中だけで取る（JS/TS は1つ、C/C++ は1つ、ほかは言語ごと）。
//! Rust の `find` と JS の `arr.find()` のように、言語をまたいだ同名を結ばないため。
//! 起点が名前だけで与えられたとき（`name`）は、言語が分からないので全体から探す。

use crate::files::read_text;
use crate::lang;
use crate::symbols::all_facts;
use crate::syntax::facts::{identifier_at, Facts};
use crate::syntax::outline::Symbol;
use crate::syntax::pos::{LineIndex, Pos};
use crate::tools::{Context, ToolError};
use serde_json::{json, Value};
use std::collections::{BTreeMap, VecDeque};
use std::path::Path;
use std::sync::Arc;

const CALLABLE: &[&str] = &["function", "method", "constructor"];
const TYPES: &[&str] = &["class", "interface", "struct", "trait", "enum"];
const MAX_NODES: usize = 300;

type Ws = Vec<(String, Arc<Facts>)>;

pub fn symbol_id(path: &str, s: &Symbol) -> String {
    format!(
        "{path}#{}:{}",
        s.name_range.start.line, s.name_range.start.col
    )
}

fn node_json(path: &str, s: &Symbol) -> Value {
    json!({
        "id": symbol_id(path, s),
        "name": s.name,
        "kind": s.kind,
        "path": path,
        "range": s.range,
        "name_range": s.name_range,
    })
}

/// ファイルの直下（どの関数の中でもない場所）を呼び出し元として表す節。位置は最初に見つけた呼び出し。
fn top_level_node(path: &str, at: crate::syntax::pos::Range) -> Value {
    json!({
        "id": format!("top:{path}"),
        "name": "（ファイルの直下）",
        "kind": "top_level",
        "path": path,
        "range": at,
        "name_range": at,
    })
}

fn unresolved_node(name: &str) -> Value {
    json!({ "id": format!("unresolved:{name}"), "name": name, "kind": "unresolved" })
}

/// 言語の系統。互いに呼び合える言語は同じ系統にまとめる。
pub(crate) fn family(path: &str) -> &'static str {
    match lang::detect(Path::new(path)) {
        Some("javascript" | "typescript" | "tsx") => "js",
        Some("c" | "cpp") => "c",
        Some(l) => l,
        None => "",
    }
}

/// 名前（Rust の `Cart::total` のような修飾は最後の要素）が一致する定義。全言語から探す。
fn defs_named<'a>(ws: &'a Ws, name: &str, kinds: &[&str]) -> Vec<(&'a str, &'a Symbol)> {
    defs_named_in(ws, name, kinds, None)
}

/// `defs_named` を、系統 `fam` のファイルに限ったもの（`None` なら全言語）。
fn defs_named_in<'a>(
    ws: &'a Ws,
    name: &str,
    kinds: &[&str],
    fam: Option<&str>,
) -> Vec<(&'a str, &'a Symbol)> {
    let short = name.rsplit("::").next().unwrap_or(name);
    ws.iter()
        .filter(|(p, _)| fam.is_none_or(|f| family(p) == f))
        .flat_map(|(p, f)| f.symbols.iter().map(move |s| (p.as_str(), s)))
        .filter(|(_, s)| kinds.contains(&s.kind) && s.name.rsplit("::").next() == Some(short))
        .collect()
}

fn confidence(member: bool, k: usize, same_file: bool) -> f64 {
    let base = if member { 0.6 } else { 0.9 };
    let c = base / k.max(1) as f64;
    let c = if same_file && !member {
        (c + 0.05).min(0.95)
    } else {
        c
    };
    (c * 100.0).round() / 100.0
}

fn reason(member: bool, k: usize) -> &'static str {
    match (member, k) {
        (_, 0) => "no_definition",
        (false, 1) => "name_match",
        (true, 1) => "member_name_match",
        (false, _) => "name_match_ambiguous",
        (true, _) => "member_name_match_ambiguous",
    }
}

fn pos_from(input: &Value) -> Option<Pos> {
    Some(Pos {
        line: input.get("line")?.as_u64()? as usize,
        col: input.get("col")?.as_u64()? as usize,
    })
}

/// 入力から起点のシンボルを決める。`symbol_id` → `path`+`line`+`col` → `name` の順に見る。
/// 見つからなければ空、名前で複数あれば候補を全部返す。
fn targets<'a>(
    ws: &'a Ws,
    ctx: &Context,
    input: &Value,
    kinds: &[&str],
) -> Result<Vec<(&'a str, &'a Symbol)>, ToolError> {
    if let Some(id) = input.get("symbol_id").and_then(Value::as_str) {
        let (path, pos) = id
            .rsplit_once('#')
            .ok_or_else(|| ToolError::invalid_input("symbol_id の形が不正"))?;
        let (l, c) = pos
            .split_once(':')
            .ok_or_else(|| ToolError::invalid_input("symbol_id の形が不正"))?;
        let at = Pos {
            line: l.parse().unwrap_or(0),
            col: c.parse().unwrap_or(0),
        };
        let found: Vec<_> = ws
            .iter()
            .filter(|(p, _)| p == path)
            .flat_map(|(p, f)| f.symbols.iter().map(move |s| (p.as_str(), s)))
            .filter(|(_, s)| s.name_range.start == at)
            .collect();
        if found.is_empty() {
            return Err(ToolError::new(
                "stale_symbol",
                format!("{id} が見つからない（編集で位置が変わった可能性）"),
            )
            .with_alternatives(&["search_symbols"]));
        }
        return Ok(found);
    }
    if let (Some(path), Some(at)) = (input.get("path").and_then(Value::as_str), pos_from(input)) {
        // 定義の名前の上ならそのシンボル、関数の中なら囲む関数
        if let Some((p, f)) = ws.iter().find(|(p, _)| p == path) {
            if let Some(s) = f
                .symbols
                .iter()
                .find(|s| crate::syntax::facts::contains(&s.name_range, at))
            {
                return Ok(vec![(p.as_str(), s)]);
            }
            let lang = lang::detect(Path::new(path)).unwrap_or("");
            let (_, text) = read_text(ctx, path)?;
            if let Some(name) = identifier_at(lang, &text, at) {
                return Ok(defs_named_in(ws, &name, kinds, Some(family(path))));
            }
            if let Some(id) = crate::syntax::facts::enclosing_function(&f.symbols, at) {
                return Ok(vec![(p.as_str(), &f.symbols[id])]);
            }
        }
        return Ok(Vec::new());
    }
    if let Some(name) = input.get("name").and_then(Value::as_str) {
        return Ok(defs_named(ws, name, kinds));
    }
    Err(ToolError::invalid_input(
        "symbol_id か path+line+col か name を指定する",
    ))
}

fn candidates_json(found: &[(&str, &Symbol)]) -> Vec<Value> {
    found.iter().map(|(p, s)| node_json(p, s)).collect()
}

/// T-04 goto_definition: 入力 `{ path, line, col }` か `{ name }`。定義の候補を確信度つきで返す。
pub fn goto_definition_tool(ctx: &Context, input: &Value) -> Result<Value, ToolError> {
    let (ws, skipped) = all_facts(ctx);
    let mut kinds: Vec<&str> = CALLABLE.to_vec();
    kinds.extend_from_slice(TYPES);
    kinds.extend_from_slice(&["namespace", "module"]);
    let found = targets(&ws, ctx, input, &kinds)?;
    let from = input.get("path").and_then(Value::as_str);
    let k = found.len();
    let mut items: Vec<Value> = found
        .iter()
        .map(|(p, s)| {
            let mut v = node_json(p, s);
            v["precision"] = json!("syntactic");
            v["confidence"] = json!(confidence(false, k, from == Some(*p)));
            v["reason"] = json!(reason(false, k));
            v
        })
        .collect();
    items.sort_by(|a, b| {
        b["confidence"]
            .as_f64()
            .partial_cmp(&a["confidence"].as_f64())
            .unwrap()
    });
    Ok(
        json!({ "items": items, "total": k, "next_cursor": null, "complete": skipped == 0, "omitted": skipped }),
    )
}

/// T-05 find_references: 名前が一致する識別子の箇所を、前後の文脈つきで返す。
pub fn find_references_tool(ctx: &Context, input: &Value) -> Result<Value, ToolError> {
    let (ws, skipped) = all_facts(ctx);
    let mut kinds: Vec<&str> = CALLABLE.to_vec();
    kinds.extend_from_slice(TYPES);
    // 起点が位置で与えられたら、その言語の系統の中だけで探す
    let (name, fam) = match input.get("name").and_then(Value::as_str) {
        Some(n) => (n.to_string(), None),
        None => {
            let found = targets(&ws, ctx, input, &kinds)?;
            let Some((p, s)) = found.first() else {
                return Ok(
                    json!({ "items": [], "total": 0, "next_cursor": null, "complete": true, "omitted": 0 }),
                );
            };
            (
                s.name.rsplit("::").next().unwrap_or(&s.name).to_string(),
                Some(family(p)),
            )
        }
    };
    let limit = input
        .get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(200)
        .clamp(1, 2000) as usize;
    let k = defs_named_in(&ws, &name, &kinds, fam).len();
    let mut items = Vec::new();
    for (path, _) in &ws {
        if fam.is_some_and(|f| family(path) != f) {
            continue;
        }
        let Ok((_, text)) = read_text(ctx, path) else {
            continue;
        };
        if !text.contains(&name) {
            continue;
        }
        let lang = lang::detect(Path::new(path)).unwrap_or("");
        let Some(tree) = crate::syntax::parse(lang, &text) else {
            continue;
        };
        let idx = LineIndex::new(&text);
        let mut cursor = tree.walk();
        let mut stack = vec![tree.root_node()];
        while let Some(node) = stack.pop() {
            if node.kind().ends_with("identifier")
                && node.utf8_text(text.as_bytes()) == Ok(name.as_str())
            {
                let range = idx.range(node.start_byte(), node.end_byte());
                let line = text
                    .lines()
                    .nth(range.start.line - 1)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                items.push(json!({
                    "path": path,
                    "range": range,
                    "context": line,
                    "precision": "syntactic",
                    "confidence": confidence(false, k.max(1), false),
                    "reason": "name_match",
                }));
            }
            stack.extend(node.children(&mut cursor));
        }
    }
    items.sort_by(|a, b| {
        (
            a["path"].as_str(),
            a["range"]["start"]["line"].as_u64(),
            a["range"]["start"]["col"].as_u64(),
        )
            .cmp(&(
                b["path"].as_str(),
                b["range"]["start"]["line"].as_u64(),
                b["range"]["start"]["col"].as_u64(),
            ))
    });
    let total = items.len();
    items.truncate(limit);
    Ok(
        json!({ "name": name, "items": items, "total": total, "next_cursor": null, "complete": skipped == 0, "omitted": total.saturating_sub(limit) + skipped }),
    )
}

struct Graph {
    nodes: BTreeMap<String, Value>,
    edges: BTreeMap<(String, String), Value>,
    omitted: usize,
}

impl Graph {
    fn new() -> Self {
        Self {
            nodes: BTreeMap::new(),
            edges: BTreeMap::new(),
            omitted: 0,
        }
    }
    /// ノードを足す。上限を超えたら足さずに false。
    fn add_node(&mut self, id: String, node: Value) -> bool {
        if self.nodes.contains_key(&id) {
            return true;
        }
        if self.nodes.len() >= MAX_NODES {
            self.omitted += 1;
            return false;
        }
        self.nodes.insert(id, node);
        true
    }
    fn add_edge(&mut self, from: &str, to: &str, site: Value, conf: f64, why: &str) {
        let e = self.edges.entry((from.to_string(), to.to_string())).or_insert_with(|| {
            json!({ "from": from, "to": to, "sites": [], "precision": "syntactic", "confidence": conf, "reason": why })
        });
        e["sites"].as_array_mut().unwrap().push(site);
    }
    fn into_json(self, root: &str) -> Value {
        json!({
            "root": root,
            "nodes": self.nodes.into_values().collect::<Vec<_>>(),
            "edges": self.edges.into_values().collect::<Vec<_>>(),
            "complete": true,
            "omitted": self.omitted,
        })
    }
}

fn depth_of(input: &Value) -> Result<usize, ToolError> {
    match input.get("depth") {
        None => Ok(1),
        Some(v) => v
            .as_u64()
            .filter(|d| (1..=6).contains(d))
            .map(|d| d as usize)
            .ok_or_else(|| ToolError::invalid_input("depth は 1〜6")),
    }
}

fn ambiguous(found: &[(&str, &Symbol)]) -> Value {
    json!({ "root": null, "nodes": [], "edges": [], "candidates": candidates_json(found), "complete": true, "omitted": 0 })
}

/// T-06 call_hierarchy: 入力は起点（symbol_id / path+line+col / name）と
/// `direction`（incoming / outgoing）・`depth`・`min_confidence`・`relations`（direct / member）。
pub fn call_hierarchy_tool(ctx: &Context, input: &Value) -> Result<Value, ToolError> {
    let incoming = match input
        .get("direction")
        .and_then(Value::as_str)
        .unwrap_or("incoming")
    {
        "incoming" => true,
        "outgoing" => false,
        _ => {
            return Err(ToolError::invalid_input(
                "direction は incoming か outgoing",
            ))
        }
    };
    let depth = depth_of(input)?;
    let min_conf = input
        .get("min_confidence")
        .and_then(Value::as_f64)
        .unwrap_or(0.0);
    let rels: Vec<&str> = input
        .get("relations")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).collect())
        .unwrap_or_else(|| vec!["direct", "member"]);
    let (ws, _) = all_facts(ctx);
    let found = targets(&ws, ctx, input, CALLABLE)?;
    if found.len() != 1 {
        return Ok(ambiguous(&found));
    }
    let (root_path, root_sym) = found[0];
    let root_id = symbol_id(root_path, root_sym);
    let mut g = Graph::new();
    g.add_node(root_id.clone(), node_json(root_path, root_sym));
    let mut queue = VecDeque::from([(root_path.to_string(), root_sym.clone(), 0usize)]);
    let mut seen = std::collections::BTreeSet::from([root_id.clone()]);
    while let Some((path, sym, d)) = queue.pop_front() {
        if d >= depth {
            continue;
        }
        let here = symbol_id(&path, &sym);
        let mut next: Vec<(String, Symbol)> = Vec::new();
        if incoming {
            let short = sym
                .name
                .rsplit("::")
                .next()
                .unwrap_or(&sym.name)
                .to_string();
            let fam = family(&path);
            let k = defs_named_in(&ws, &short, CALLABLE, Some(fam)).len();
            for (p, f) in ws.iter().filter(|(p, _)| family(p) == fam) {
                for call in f.calls.iter().filter(|c| c.name == short) {
                    let rel = if call.member { "member" } else { "direct" };
                    let conf = confidence(call.member, k, *p == path);
                    if !rels.contains(&rel) || conf < min_conf {
                        continue;
                    }
                    let site = json!({ "path": p, "range": call.range });
                    // 関数の外（名前の無い関数の中・ファイルの直下）の呼び出しは、ファイルの直下の節にまとめる。
                    // 落とすと「呼び出し元は無い」と見え、しかも漏れなし（complete）と報告してしまう
                    let Some(cid) = call.caller else {
                        let id = format!("top:{p}");
                        if g.add_node(id.clone(), top_level_node(p, call.range)) {
                            g.add_edge(&id, &here, site, conf, reason(call.member, k));
                        }
                        continue;
                    };
                    let caller = &f.symbols[cid];
                    let id = symbol_id(p, caller);
                    if !g.add_node(id.clone(), node_json(p, caller)) {
                        continue;
                    }
                    g.add_edge(&id, &here, site, conf, reason(call.member, k));
                    if seen.insert(id) {
                        next.push((p.clone(), caller.clone()));
                    }
                }
            }
        } else {
            let Some((_, f)) = ws.iter().find(|(p, _)| *p == path) else {
                continue;
            };
            for call in f.calls.iter().filter(|c| c.caller == Some(sym.id)) {
                let rel = if call.member { "member" } else { "direct" };
                let defs = defs_named_in(&ws, &call.name, CALLABLE, Some(family(&path)));
                let k = defs.len();
                let site = json!({ "path": path, "range": call.range });
                if k == 0 {
                    let conf = 0.3;
                    if !rels.contains(&rel) || conf < min_conf {
                        continue;
                    }
                    let id = format!("unresolved:{}", call.name);
                    if g.add_node(id.clone(), unresolved_node(&call.name)) {
                        g.add_edge(&here, &id, site, conf, "no_definition");
                    }
                    continue;
                }
                for (p, callee) in defs {
                    let conf = confidence(call.member, k, p == path);
                    if !rels.contains(&rel) || conf < min_conf {
                        continue;
                    }
                    let id = symbol_id(p, callee);
                    if !g.add_node(id.clone(), node_json(p, callee)) {
                        continue;
                    }
                    g.add_edge(&here, &id, site.clone(), conf, reason(call.member, k));
                    if seen.insert(id) {
                        next.push((p.to_string(), callee.clone()));
                    }
                }
            }
        }
        for (p, s) in next {
            queue.push_back((p, s, d + 1));
        }
    }
    Ok(g.into_json(&root_id))
}

/// T-07 type_hierarchy: 入力は起点と `direction`（supertypes / subtypes）・`depth`・`min_confidence`。
/// Rust の impl のシンボル名（`Wrap<T>` のように型の書き方のまま）から、型の名前だけを取る。
fn impl_type_name(name: &str) -> &str {
    name.split('<').next().unwrap_or(name).trim()
}

pub fn type_hierarchy_tool(ctx: &Context, input: &Value) -> Result<Value, ToolError> {
    let up = match input
        .get("direction")
        .and_then(Value::as_str)
        .unwrap_or("supertypes")
    {
        "supertypes" => true,
        "subtypes" => false,
        _ => {
            return Err(ToolError::invalid_input(
                "direction は supertypes か subtypes",
            ))
        }
    };
    let depth = depth_of(input)?;
    let min_conf = input
        .get("min_confidence")
        .and_then(Value::as_f64)
        .unwrap_or(0.0);
    let (ws, _) = all_facts(ctx);
    let found = targets(&ws, ctx, input, TYPES)?;
    if found.len() != 1 {
        return Ok(ambiguous(&found));
    }
    let (root_path, root_sym) = found[0];
    let root_id = symbol_id(root_path, root_sym);
    let mut g = Graph::new();
    g.add_node(root_id.clone(), node_json(root_path, root_sym));
    let mut queue = VecDeque::from([(root_path.to_string(), root_sym.clone(), 0usize)]);
    let mut seen = std::collections::BTreeSet::from([root_id.clone()]);
    while let Some((path, sym, d)) = queue.pop_front() {
        if d >= depth {
            continue;
        }
        let here = symbol_id(&path, &sym);
        let mut next = Vec::new();
        if up {
            // この型（Rust では同名の impl も含む）が継承・実装する基底
            for (p, f) in &ws {
                for b in &f.bases {
                    let owner = &f.symbols[b.class_id];
                    let same = (*p == path && owner.id == sym.id)
                        || (owner.kind == "impl"
                            && impl_type_name(&owner.name) == sym.name
                            && family(p) == family(&path));
                    if !same {
                        continue;
                    }
                    let defs = defs_named_in(&ws, &b.base, TYPES, Some(family(p)));
                    let k = defs.len();
                    let site = json!({ "path": p, "range": b.range });
                    if k == 0 {
                        let id = format!("unresolved:{}", b.base);
                        if 0.3 >= min_conf && g.add_node(id.clone(), unresolved_node(&b.base)) {
                            g.add_edge(&here, &id, site, 0.3, "no_definition");
                        }
                        continue;
                    }
                    for (dp, def) in defs {
                        let conf = confidence(false, k, dp == p);
                        if conf < min_conf {
                            continue;
                        }
                        let id = symbol_id(dp, def);
                        if g.add_node(id.clone(), node_json(dp, def)) {
                            g.add_edge(&here, &id, site.clone(), conf, reason(false, k));
                            if seen.insert(id) {
                                next.push((dp.to_string(), def.clone()));
                            }
                        }
                    }
                }
            }
        } else {
            let fam = family(&path);
            let k = defs_named_in(&ws, &sym.name, TYPES, Some(fam)).len();
            for (p, f) in ws.iter().filter(|(p, _)| family(p) == fam) {
                for b in f.bases.iter().filter(|b| b.base == sym.name) {
                    let owner = &f.symbols[b.class_id];
                    // Rust の impl は、実装している型の定義に置き換える（無ければ impl のまま）
                    let (op, os) = if owner.kind == "impl" {
                        defs_named_in(&ws, impl_type_name(&owner.name), TYPES, Some(fam))
                            .into_iter()
                            .next()
                            .unwrap_or((p.as_str(), owner))
                    } else {
                        (p.as_str(), owner)
                    };
                    let conf = confidence(false, k, op == path);
                    if conf < min_conf {
                        continue;
                    }
                    let id = symbol_id(op, os);
                    if g.add_node(id.clone(), node_json(op, os)) {
                        g.add_edge(
                            &id,
                            &here,
                            json!({ "path": p, "range": b.range }),
                            conf,
                            reason(false, k),
                        );
                        if seen.insert(id) {
                            next.push((op.to_string(), os.clone()));
                        }
                    }
                }
            }
        }
        for (p, s) in next {
            queue.push_back((p, s, d + 1));
        }
    }
    Ok(g.into_json(&root_id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn project() -> (tempfile::TempDir, Context) {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();
        fs::create_dir_all(r.join("api")).unwrap();
        fs::create_dir_all(r.join("pay")).unwrap();
        fs::write(
            r.join("pay/service.py"),
            "class Base:\n    pass\n\nclass PaymentService(Base):\n    def charge_card(self, order):\n        validate(order)\n        return self.gateway.authorize(order)\n\ndef validate(order):\n    pass\n",
        )
        .unwrap();
        fs::write(
            r.join("api/checkout.py"),
            "from pay.service import PaymentService\n\ndef checkout_handler(req):\n    svc = PaymentService()\n    return svc.charge_card(req)\n\ndef post_checkout(req):\n    return checkout_handler(req)\n",
        )
        .unwrap();
        fs::write(r.join("legacy.py"), "def charge_card(x):\n    pass\n").unwrap();
        let ctx = Context::new(r.to_path_buf());
        (dir, ctx)
    }

    fn names(v: &Value, key: &str) -> Vec<String> {
        let mut n: Vec<String> = v[key]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["name"].as_str().unwrap().to_string())
            .collect();
        n.sort();
        n
    }

    /// Rust の `find` と JS の `xs.find()` のように、言語をまたいだ同名を結ばない（自動ウォークスルーで発見）。
    fn mixed() -> (tempfile::TempDir, Context) {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();
        fs::write(
            r.join("lib.rs"),
            "fn find() -> u32 {\n    in_path()\n}\n\nfn in_path() -> u32 {\n    1\n}\n",
        )
        .unwrap();
        fs::write(
            r.join("app.js"),
            "function pick(xs) {\n  return xs.find((x) => x);\n}\n\nfunction in_path() {\n  return 2;\n}\n",
        )
        .unwrap();
        fs::write(
            r.join("view.ts"),
            "export function show(xs) {\n  return in_path();\n}\n",
        )
        .unwrap();
        let ctx = Context::new(r.to_path_buf());
        (dir, ctx)
    }

    #[test]
    fn calls_are_matched_only_within_the_same_language_family() {
        let (_d, ctx) = mixed();
        // Rust の find の呼び出し元に、JS の xs.find() を持つ pick は入らない
        let out = call_hierarchy_tool(
            &ctx,
            &json!({"path": "lib.rs", "line": 1, "col": 4, "direction": "incoming", "depth": 3}),
        )
        .unwrap();
        assert_eq!(names(&out, "nodes"), vec!["find"]);
        // Rust の in_path の呼び出し元は Rust の find だけ。同名の JS の定義は確信度を割らない
        let out = call_hierarchy_tool(
            &ctx,
            &json!({"path": "lib.rs", "line": 5, "col": 4, "direction": "incoming"}),
        )
        .unwrap();
        assert_eq!(names(&out, "nodes"), vec!["find", "in_path"]);
        assert_eq!(out["edges"][0]["confidence"], 0.95);
        // JS と TS は同じ系統。TS の show の呼び出し先は JS の in_path（Rust のものではない）
        let out = call_hierarchy_tool(
            &ctx,
            &json!({"path": "view.ts", "line": 1, "col": 17, "direction": "outgoing"}),
        )
        .unwrap();
        let ids: Vec<&str> = out["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| n["id"].as_str().unwrap())
            .collect();
        assert!(ids.iter().any(|i| i.starts_with("app.js#")), "{ids:?}");
        assert!(!ids.iter().any(|i| i.starts_with("lib.rs#")), "{ids:?}");
    }

    #[test]
    fn definitions_and_references_by_position_stay_in_the_language_family() {
        let (_d, ctx) = mixed();
        // lib.rs 2行目の in_path の上 → Rust の定義だけ
        let out =
            goto_definition_tool(&ctx, &json!({"path": "lib.rs", "line": 2, "col": 5})).unwrap();
        assert_eq!(out["total"], 1);
        assert_eq!(out["items"][0]["path"], "lib.rs");
        let out =
            find_references_tool(&ctx, &json!({"path": "lib.rs", "line": 5, "col": 4})).unwrap();
        let paths: Vec<&str> = out["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["path"].as_str().unwrap())
            .collect();
        assert!(paths.iter().all(|p| *p == "lib.rs"), "{paths:?}");
        // 名前だけで聞いたときは言語が分からないので全体から
        let out = goto_definition_tool(&ctx, &json!({"name": "in_path"})).unwrap();
        assert_eq!(out["total"], 2);
    }

    #[test]
    fn family_groups_languages_that_call_each_other() {
        assert_eq!(family("a.js"), family("b.tsx"));
        assert_eq!(family("a.ts"), family("b.mjs"));
        assert_eq!(family("a.c"), family("b.hpp"));
        assert_ne!(family("a.rs"), family("b.js"));
        assert_ne!(family("a.py"), family("b.java"));
    }

    #[test]
    fn goto_definition_by_position_lists_candidates_with_confidence() {
        let (_d, ctx) = project();
        // checkout.py 5行目の charge_card の上
        let out = goto_definition_tool(
            &ctx,
            &json!({"path": "api/checkout.py", "line": 5, "col": 16}),
        )
        .unwrap();
        assert_eq!(out["total"], 2, "同名の定義が2つ");
        assert_eq!(out["items"][0]["reason"], "name_match_ambiguous");
        assert_eq!(out["items"][0]["confidence"], 0.45);
        assert_eq!(out["items"][0]["precision"], "syntactic");
    }

    #[test]
    fn find_references_returns_sites_with_context() {
        let (_d, ctx) = project();
        let out = find_references_tool(&ctx, &json!({"name": "checkout_handler"})).unwrap();
        assert_eq!(out["total"], 2);
        assert_eq!(out["items"][1]["context"], "return checkout_handler(req)");
    }

    #[test]
    fn incoming_call_hierarchy_with_depth_and_member_confidence() {
        let (_d, ctx) = project();
        let out = call_hierarchy_tool(
            &ctx,
            &json!({"symbol_id": "pay/service.py#5:9", "direction": "incoming", "depth": 2}),
        )
        .unwrap();
        assert_eq!(
            names(&out, "nodes"),
            vec!["charge_card", "checkout_handler", "post_checkout"]
        );
        let e = out["edges"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["from"] == "api/checkout.py#3:5")
            .unwrap();
        assert_eq!(e["reason"], "member_name_match_ambiguous");
        assert_eq!(e["confidence"], 0.3);
    }

    #[test]
    fn min_confidence_and_relation_filters_drop_edges() {
        let (_d, ctx) = project();
        let out = call_hierarchy_tool(
            &ctx,
            &json!({"symbol_id": "pay/service.py#5:9", "direction": "incoming", "min_confidence": 0.5}),
        )
        .unwrap();
        assert_eq!(names(&out, "nodes"), vec!["charge_card"]);
        let out = call_hierarchy_tool(
            &ctx,
            &json!({"symbol_id": "pay/service.py#5:9", "relations": ["direct"]}),
        )
        .unwrap();
        assert_eq!(out["edges"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn outgoing_calls_include_unresolved_targets() {
        let (_d, ctx) = project();
        let out = call_hierarchy_tool(
            &ctx,
            &json!({"symbol_id": "pay/service.py#5:9", "direction": "outgoing"}),
        )
        .unwrap();
        assert_eq!(
            names(&out, "nodes"),
            vec!["authorize", "charge_card", "validate"]
        );
        let v = out["edges"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["to"] == "pay/service.py#9:5")
            .unwrap();
        assert_eq!(v["confidence"], 0.95, "同じファイルの一意な直接呼び出し");
        let u = out["edges"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["to"] == "unresolved:authorize")
            .unwrap();
        assert_eq!(u["reason"], "no_definition");
    }

    #[test]
    fn ambiguous_name_returns_candidates_instead_of_a_graph() {
        let (_d, ctx) = project();
        let out = call_hierarchy_tool(&ctx, &json!({"name": "charge_card"})).unwrap();
        assert_eq!(out["root"], Value::Null);
        assert_eq!(out["candidates"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn type_hierarchy_both_directions() {
        let (_d, ctx) = project();
        let up = type_hierarchy_tool(
            &ctx,
            &json!({"name": "PaymentService", "direction": "supertypes"}),
        )
        .unwrap();
        assert_eq!(names(&up, "nodes"), vec!["Base", "PaymentService"]);
        let down =
            type_hierarchy_tool(&ctx, &json!({"name": "Base", "direction": "subtypes"})).unwrap();
        assert_eq!(names(&down, "nodes"), vec!["Base", "PaymentService"]);
        assert_eq!(down["edges"][0]["from"], "pay/service.py#4:7");
    }

    #[test]
    fn rust_trait_impls_appear_as_subtypes() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            dir.path().join("lib.rs"),
            "trait Shape {}\nstruct Circle;\nimpl Shape for Circle {}\n",
        )
        .unwrap();
        let ctx = Context::new(dir.path().to_path_buf());
        let down =
            type_hierarchy_tool(&ctx, &json!({"name": "Shape", "direction": "subtypes"})).unwrap();
        assert_eq!(names(&down, "nodes"), vec!["Circle", "Shape"]);
        let up = type_hierarchy_tool(&ctx, &json!({"name": "Circle"})).unwrap();
        assert_eq!(names(&up, "nodes"), vec!["Circle", "Shape"]);
    }

    #[test]
    fn generic_impls_and_bases_are_followed_both_ways() {
        // 総称型の impl（impl<T> Shape for Wrap<T>）と、総称型の基底（Box[Shape]、Repo<Square>）
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();
        fs::write(
            r.join("lib.rs"),
            "trait Shape {}\nstruct Wrap<T>(T);\nimpl<T> Shape for Wrap<T> {}\n",
        )
        .unwrap();
        fs::write(
            r.join("shapes.py"),
            "class Box(Generic[T]):\n    pass\n\nclass ShapeBox(Box[int]):\n    pass\n",
        )
        .unwrap();
        fs::write(
            r.join("Repo.java"),
            "class Repo<T> {}\nclass SquareRepo extends Repo<Square> {}\n",
        )
        .unwrap();
        let ctx = Context::new(r.to_path_buf());
        let sub = |n: &str| {
            names(
                &type_hierarchy_tool(&ctx, &json!({"name": n, "direction": "subtypes"})).unwrap(),
                "nodes",
            )
        };
        let sup = |n: &str| {
            names(
                &type_hierarchy_tool(&ctx, &json!({"name": n})).unwrap(),
                "nodes",
            )
        };
        assert_eq!(sub("Shape"), vec!["Shape", "Wrap"]);
        assert_eq!(sup("Wrap"), vec!["Shape", "Wrap"]);
        assert_eq!(sub("Box"), vec!["Box", "ShapeBox"]);
        assert_eq!(sup("ShapeBox"), vec!["Box", "ShapeBox"]);
        assert_eq!(sub("Repo"), vec!["Repo", "SquareRepo"]);
        assert_eq!(sup("SquareRepo"), vec!["Repo", "SquareRepo"]);
    }

    #[test]
    fn calls_outside_any_function_appear_as_the_file_top_level() {
        // 関数の外の呼び出し（名前の無い関数の中・ファイルの直下）も、呼び出し元から落とさない
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();
        fs::write(
            r.join("app.js"),
            "function setZoom(z) {}\nconst ACTIONS = {\n  'zoom:in': () => setZoom(2),\n};\nfunction start() { setZoom(1); }\nsetZoom(3);\n",
        )
        .unwrap();
        fs::write(
            r.join("main.py"),
            "def main():\n    pass\n\nif __name__ == '__main__':\n    main()\n",
        )
        .unwrap();
        let ctx = Context::new(r.to_path_buf());
        let v = call_hierarchy_tool(&ctx, &json!({"name": "setZoom"})).unwrap();
        assert_eq!(
            names(&v, "nodes"),
            vec!["setZoom", "start", "（ファイルの直下）"]
        );
        // ファイルの直下の2か所は1つの節・1つの辺にまとめ、呼んだ場所を sites に2つ持つ
        let top = v["edges"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["from"] == "top:app.js")
            .unwrap();
        assert_eq!(top["sites"].as_array().unwrap().len(), 2);
        let node = v["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["id"] == "top:app.js")
            .unwrap();
        assert_eq!(node["path"], "app.js");
        assert_eq!(node["name_range"]["start"]["line"], 3);
        let py = call_hierarchy_tool(&ctx, &json!({"name": "main"})).unwrap();
        assert_eq!(names(&py, "nodes"), vec!["main", "（ファイルの直下）"]);
    }

    #[test]
    fn invalid_inputs_are_rejected() {
        let (_d, ctx) = project();
        assert_eq!(
            call_hierarchy_tool(&ctx, &json!({"name": "validate", "direction": "x"}))
                .unwrap_err()
                .code,
            "invalid_input"
        );
        assert_eq!(
            call_hierarchy_tool(&ctx, &json!({"name": "validate", "depth": 9}))
                .unwrap_err()
                .code,
            "invalid_input"
        );
        assert_eq!(
            call_hierarchy_tool(&ctx, &json!({})).unwrap_err().code,
            "invalid_input"
        );
        assert_eq!(
            call_hierarchy_tool(&ctx, &json!({"symbol_id": "pay/service.py#99:1"}))
                .unwrap_err()
                .code,
            "stale_symbol"
        );
    }
}
