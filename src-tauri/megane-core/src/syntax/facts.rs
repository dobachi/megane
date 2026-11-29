//! ファイルごとの構文上の事実: 呼び出しの箇所と、型の継承（基底の名前）。
//!
//! 構文推定の呼び出し階層（FR-06）と型階層（FR-07）の材料になる。名前は解決しない（推定は relations.rs）。

use super::outline::{outline, Symbol};
use super::pos::{LineIndex, Pos, Range};
use std::sync::OnceLock;
use tree_sitter::{Language, Node, Query, QueryCursor, StreamingIterator};

/// 呼び出しの箇所。
#[derive(Debug, Clone, PartialEq)]
pub struct Call {
    /// 呼ばれる名前（修飾を外した最後の識別子）
    pub name: String,
    pub range: Range,
    /// 囲んでいる関数・メソッドのシンボル id（トップレベルなら None）
    pub caller: Option<usize>,
    /// `obj.m()` や `a::b()` のように、受け手や修飾がある呼び出し
    pub member: bool,
}

/// 型の継承。`class_id` のシンボルが `base` という名前の型を継承・実装する。
#[derive(Debug, Clone, PartialEq)]
pub struct Base {
    pub class_id: usize,
    pub base: String,
    pub range: Range,
}

#[derive(Debug, Clone, Default)]
pub struct Facts {
    pub symbols: Vec<Symbol>,
    pub calls: Vec<Call>,
    pub bases: Vec<Base>,
}

// @callee は直接の呼び出し、@member は受け手・修飾つきの呼び出し
const PY_CALLS: &str = r#"
(call function: (identifier) @callee)
(call function: (attribute attribute: (identifier) @member))
"#;
const JAVA_CALLS: &str = r#"
(method_invocation object: (_) name: (identifier) @member)
(method_invocation !object name: (identifier) @callee)
(object_creation_expression type: (type_identifier) @callee)
"#;
const C_CALLS: &str = r#"
(call_expression function: (identifier) @callee)
(call_expression function: (field_expression field: (field_identifier) @member))
"#;
const CPP_CALLS: &str = r#"
(call_expression function: (identifier) @callee)
(call_expression function: (field_expression field: (field_identifier) @member))
(call_expression function: (qualified_identifier name: (identifier) @member))
"#;
const RUST_CALLS: &str = r#"
(call_expression function: (identifier) @callee)
(call_expression function: (scoped_identifier name: (identifier) @member))
(call_expression function: (field_expression field: (field_identifier) @member))
"#;

const JS_CALLS: &str = r#"
(call_expression function: (identifier) @callee)
(call_expression function: (member_expression property: (property_identifier) @member))
(new_expression constructor: (identifier) @callee)
(new_expression constructor: (member_expression property: (property_identifier) @member))
"#;

// @class は継承する側の名前、@base は基底の名前
const PY_BASES: &str = r#"
(class_definition name: (identifier) @class superclasses: (argument_list (identifier) @base))
(class_definition name: (identifier) @class superclasses: (argument_list (attribute attribute: (identifier) @base)))
(class_definition name: (identifier) @class superclasses: (argument_list (subscript value: (identifier) @base)))
(class_definition name: (identifier) @class superclasses: (argument_list (subscript value: (attribute attribute: (identifier) @base))))
"#;
const JAVA_BASES: &str = r#"
(class_declaration name: (identifier) @class superclass: (superclass (type_identifier) @base))
(class_declaration name: (identifier) @class superclass: (superclass (generic_type (type_identifier) @base)))
(class_declaration name: (identifier) @class interfaces: (super_interfaces (type_list (type_identifier) @base)))
(class_declaration name: (identifier) @class interfaces: (super_interfaces (type_list (generic_type (type_identifier) @base))))
(interface_declaration name: (identifier) @class (extends_interfaces (type_list (type_identifier) @base)))
(interface_declaration name: (identifier) @class (extends_interfaces (type_list (generic_type (type_identifier) @base))))
"#;
const CPP_BASES: &str = r#"
(class_specifier name: (type_identifier) @class (base_class_clause (type_identifier) @base))
(class_specifier name: (type_identifier) @class (base_class_clause (template_type name: (type_identifier) @base)))
(struct_specifier name: (type_identifier) @class (base_class_clause (type_identifier) @base))
(struct_specifier name: (type_identifier) @class (base_class_clause (template_type name: (type_identifier) @base)))
"#;
const RUST_BASES: &str = r#"
(impl_item trait: (type_identifier) @base type: (type_identifier) @class)
(impl_item trait: (generic_type type: (type_identifier) @base) type: (type_identifier) @class)
(impl_item trait: (type_identifier) @base type: (generic_type type: (type_identifier) @class))
(impl_item trait: (generic_type type: (type_identifier) @base) type: (generic_type type: (type_identifier) @class))
(trait_item name: (type_identifier) @class bounds: (trait_bounds (type_identifier) @base))
"#;

const JS_BASES: &str = r#"
(class_declaration name: (identifier) @class (class_heritage (identifier) @base))
(class_declaration name: (identifier) @class (class_heritage (member_expression property: (property_identifier) @base)))
"#;
const TS_BASES: &str = r#"
(class_declaration name: (type_identifier) @class (class_heritage (extends_clause value: (identifier) @base)))
(class_declaration name: (type_identifier) @class (class_heritage (implements_clause (type_identifier) @base)))
(abstract_class_declaration name: (type_identifier) @class (class_heritage (extends_clause value: (identifier) @base)))
(abstract_class_declaration name: (type_identifier) @class (class_heritage (implements_clause (type_identifier) @base)))
(interface_declaration name: (type_identifier) @class (extends_type_clause (type_identifier) @base))
"#;

fn compiled(lang: &str, which: &str) -> Option<&'static Query> {
    static CACHE: OnceLock<Vec<(&'static str, &'static str, Query)>> = OnceLock::new();
    let all = CACHE.get_or_init(|| {
        let table: [(&str, &str, &str); 15] = [
            ("python", "calls", PY_CALLS),
            ("java", "calls", JAVA_CALLS),
            ("c", "calls", C_CALLS),
            ("cpp", "calls", CPP_CALLS),
            ("rust", "calls", RUST_CALLS),
            ("python", "bases", PY_BASES),
            ("java", "bases", JAVA_BASES),
            ("cpp", "bases", CPP_BASES),
            ("rust", "bases", RUST_BASES),
            ("javascript", "calls", JS_CALLS),
            ("typescript", "calls", JS_CALLS),
            ("tsx", "calls", JS_CALLS),
            ("javascript", "bases", JS_BASES),
            ("typescript", "bases", TS_BASES),
            ("tsx", "bases", TS_BASES),
        ];
        table
            .into_iter()
            .map(|(l, w, src)| {
                let g: Language = super::grammar(l).expect("対象言語の文法");
                let q = Query::new(&g, src)
                    .unwrap_or_else(|e| panic!("{l} の {w} のクエリが不正: {e}"));
                (l, w, q)
            })
            .collect()
    });
    all.iter()
        .find(|(l, w, _)| *l == lang && *w == which)
        .map(|(_, _, q)| q)
}

/// 位置を含む最も内側の関数・メソッド・コンストラクタ。
pub fn enclosing_function(symbols: &[Symbol], at: Pos) -> Option<usize> {
    symbols
        .iter()
        .filter(|s| matches!(s.kind, "function" | "method" | "constructor"))
        .filter(|s| contains(&s.range, at))
        .max_by_key(|s| s.depth)
        .map(|s| s.id)
}

pub fn contains(r: &Range, p: Pos) -> bool {
    (r.start.line, r.start.col) <= (p.line, p.col) && (p.line, p.col) <= (r.end.line, r.end.col)
}

fn node_text(node: Node, text: &str) -> String {
    node.utf8_text(text.as_bytes())
        .unwrap_or_default()
        .to_string()
}

/// ファイルの事実を取り出す。対象外の言語なら None。
pub fn extract(lang: &str, text: &str) -> Option<Facts> {
    let symbols = outline(lang, text)?;
    let tree = super::parse(lang, text)?;
    let idx = LineIndex::new(text);
    let root = tree.root_node();
    let mut calls = Vec::new();
    if let Some(q) = compiled(lang, "calls") {
        let names = q.capture_names();
        let mut cur = QueryCursor::new();
        let mut it = cur.matches(q, root, text.as_bytes());
        while let Some(m) = it.next() {
            for cap in m.captures() {
                let member = names[cap.index as usize] == "member";
                let range = idx.range(cap.node.start_byte(), cap.node.end_byte());
                calls.push(Call {
                    name: node_text(cap.node, text),
                    range,
                    caller: enclosing_function(&symbols, range.start),
                    member,
                });
            }
        }
    }
    calls.sort_by_key(|c| (c.range.start.line, c.range.start.col));
    calls.dedup_by(|a, b| a.range == b.range);

    let mut bases = Vec::new();
    if let Some(q) = compiled(lang, "bases") {
        let names = q.capture_names();
        let mut cur = QueryCursor::new();
        let mut it = cur.matches(q, root, text.as_bytes());
        while let Some(m) = it.next() {
            let mut class = None;
            let mut base = None;
            for cap in m.captures() {
                match names[cap.index as usize] {
                    "class" => class = Some(cap.node),
                    "base" => base = Some(cap.node),
                    _ => {}
                }
            }
            let (Some(c), Some(b)) = (class, base) else {
                continue;
            };
            let cpos = idx.pos(c.start_byte());
            // 継承する側のシンボル: 名前の位置が一致する型（Rust の impl は impl のシンボル）
            let Some(sym) = symbols.iter().find(|s| s.name_range.start == cpos) else {
                continue;
            };
            bases.push(Base {
                class_id: sym.id,
                base: node_text(b, text),
                range: idx.range(b.start_byte(), b.end_byte()),
            });
        }
    }
    Some(Facts {
        symbols,
        calls,
        bases,
    })
}

/// 位置にある識別子の名前（構文推定の定義ジャンプの起点）。
pub fn identifier_at(lang: &str, text: &str, at: Pos) -> Option<String> {
    let tree = super::parse(lang, text)?;
    let idx = LineIndex::new(text);
    // 位置（行・列）をバイト位置に戻す
    let line_start = text
        .split_inclusive('\n')
        .take(at.line - 1)
        .map(str::len)
        .sum::<usize>();
    let line = text[line_start..].split('\n').next().unwrap_or("");
    let byte_in_line: usize = line
        .chars()
        .take(at.col.saturating_sub(1))
        .map(char::len_utf8)
        .sum();
    let byte = line_start + byte_in_line;
    let node = tree.root_node().descendant_for_byte_range(byte, byte)?;
    let _ = idx;
    if node.kind().ends_with("identifier") {
        Some(node_text(node, text))
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn calls(lang: &str, src: &str) -> Vec<(String, Option<String>, bool)> {
        let f = extract(lang, src).unwrap();
        f.calls
            .iter()
            .map(|c| {
                (
                    c.name.clone(),
                    c.caller.map(|i| f.symbols[i].name.clone()),
                    c.member,
                )
            })
            .collect()
    }

    fn bases(lang: &str, src: &str) -> Vec<(String, String)> {
        let f = extract(lang, src).unwrap();
        f.bases
            .iter()
            .map(|b| (f.symbols[b.class_id].name.clone(), b.base.clone()))
            .collect()
    }

    fn c(n: &str, caller: Option<&str>, member: bool) -> (String, Option<String>, bool) {
        (n.into(), caller.map(String::from), member)
    }

    #[test]
    fn generic_bases_are_found_by_their_type_name() {
        // 総称型の基底（Box[Shape]、Repo<Square>、Comparable<Square>）も名前で拾う
        let py = "class ShapeBox(Box[Shape], typing.Generic[T]):\n    pass\n";
        assert_eq!(
            bases("python", py),
            vec![
                ("ShapeBox".into(), "Box".into()),
                ("ShapeBox".into(), "Generic".into())
            ]
        );
        let java = "class SquareRepo extends Repo<Square> implements Comparable<Square>, Named {}\ninterface Named extends Holder<Shape> {}\n";
        assert_eq!(
            bases("java", java),
            vec![
                ("SquareRepo".into(), "Repo".into()),
                ("SquareRepo".into(), "Comparable".into()),
                ("SquareRepo".into(), "Named".into()),
                ("Named".into(), "Holder".into())
            ]
        );

        assert_eq!(
            bases("rust", "impl From<u8> for Id {}\nimpl<T> Default for Wrap<T> {}\nimpl<T> From<T> for Cell<T> {}\n"),
            vec![
                ("Id".into(), "From".into()),
                // impl のシンボル名は型の書き方のまま（型階層は <…> を外して比べる）
                ("Wrap<T>".into(), "Default".into()),
                ("Cell<T>".into(), "From".into())
            ]
        );
        assert_eq!(
            bases("cpp", "class V : public Vec<int>, Named {};\n"),
            vec![("V".into(), "Vec".into()), ("V".into(), "Named".into())]
        );
    }

    #[test]
    fn python_calls_and_bases() {
        let src = "class Svc(Base, mod.Mixin):\n    def run(self):\n        helper()\n        self.gw.authorize()\n\nhelper()\n";
        assert_eq!(
            calls("python", src),
            vec![
                c("helper", Some("run"), false),
                c("authorize", Some("run"), true),
                c("helper", None, false)
            ]
        );
        assert_eq!(
            bases("python", src),
            vec![
                ("Svc".into(), "Base".into()),
                ("Svc".into(), "Mixin".into())
            ]
        );
    }

    #[test]
    fn java_calls_and_bases() {
        let src = "class A extends B implements I, J {\n  void m() { run(); svc.charge(); new Cart(); }\n}\ninterface I extends K {}\n";
        assert_eq!(
            calls("java", src),
            vec![
                c("run", Some("m"), false),
                c("charge", Some("m"), true),
                c("Cart", Some("m"), false)
            ]
        );
        assert_eq!(
            bases("java", src),
            vec![
                ("A".into(), "B".into()),
                ("A".into(), "I".into()),
                ("A".into(), "J".into()),
                ("I".into(), "K".into())
            ]
        );
    }

    #[test]
    fn c_and_cpp_calls_and_bases() {
        assert_eq!(
            calls("c", "int f(void) { g(); s.cb(); return 0; }\n"),
            vec![c("g", Some("f"), false), c("cb", Some("f"), true)]
        );
        let src = "class D : public B, private C { void m() { std::sort(); obj.run(); h(); } };\n";
        assert_eq!(
            calls("cpp", src),
            vec![
                c("sort", Some("m"), true),
                c("run", Some("m"), true),
                c("h", Some("m"), false)
            ]
        );
        assert_eq!(
            bases("cpp", src),
            vec![("D".into(), "B".into()), ("D".into(), "C".into())]
        );
    }

    #[test]
    fn rust_calls_and_trait_impls() {
        let src =
            "trait T: Clone {}\nstruct S;\nimpl T for S {}\nfn f() { g(); S::new(); x.run(); }\n";
        assert_eq!(
            calls("rust", src),
            vec![
                c("g", Some("f"), false),
                c("new", Some("f"), true),
                c("run", Some("f"), true)
            ]
        );
        assert_eq!(
            bases("rust", src),
            vec![("T".into(), "Clone".into()), ("S".into(), "T".into())]
        );
    }

    #[test]
    fn identifier_at_finds_the_name_under_the_cursor() {
        let src = "def f():\n    helper(1)\n";
        assert_eq!(
            identifier_at("python", src, Pos { line: 2, col: 7 }),
            Some("helper".into())
        );
        assert_eq!(identifier_at("python", src, Pos { line: 2, col: 12 }), None);
    }

    #[test]
    fn javascript_and_typescript_calls_and_bases() {
        let js = "class A extends React.Component {}\nclass B extends A {}\nfunction f() {\n  g();\n  obj.h();\n  new Map();\n}\n";
        assert_eq!(
            calls("javascript", js),
            vec![
                c("g", Some("f"), false),
                c("h", Some("f"), true),
                c("Map", Some("f"), false),
            ]
        );
        assert_eq!(
            bases("javascript", js),
            vec![("A".into(), "Component".into()), ("B".into(), "A".into())]
        );
        let ts =
            "interface I extends J {}\nclass C extends D implements I {\n  m() { this.n(); }\n}\n";
        assert_eq!(calls("typescript", ts), vec![c("n", Some("m"), true)]);
        let mut b = bases("typescript", ts);
        b.sort();
        assert_eq!(
            b,
            vec![
                ("C".into(), "D".into()),
                ("C".into(), "I".into()),
                ("I".into(), "J".into())
            ]
        );
        assert_eq!(
            identifier_at("typescript", ts, Pos { line: 3, col: 14 }),
            Some("n".into())
        );
    }
}
