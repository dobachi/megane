//! アウトライン（FR-03, T-03）: ファイル内のクラス・関数・メソッドなどを、入れ子の木として取り出す。
//!
//! 言語ごとに tree-sitter のクエリで定義を拾い（`@def.<種別>` と `@name`）、範囲の包含で親子を決める。
//! クラス等の内側にある関数はメソッドとして扱う。

use super::pos::{LineIndex, Range};
use serde::Serialize;
use std::sync::OnceLock;
use tree_sitter::{Language, Query, QueryCursor, StreamingIterator};

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Symbol {
    pub id: usize,
    pub name: String,
    pub kind: &'static str,
    pub range: Range,
    pub name_range: Range,
    pub parent: Option<usize>,
    pub depth: usize,
}

const PYTHON: &str = r#"
(class_definition name: (identifier) @name) @def.class
(function_definition name: (identifier) @name) @def.function
"#;

const JAVA: &str = r#"
(class_declaration name: (identifier) @name) @def.class
(interface_declaration name: (identifier) @name) @def.interface
(enum_declaration name: (identifier) @name) @def.enum
(record_declaration name: (identifier) @name) @def.class
(method_declaration name: (identifier) @name) @def.method
(constructor_declaration name: (identifier) @name) @def.constructor
"#;

const C: &str = r#"
(function_definition declarator: (function_declarator declarator: (identifier) @name)) @def.function
(function_definition declarator: (pointer_declarator declarator: (function_declarator declarator: (identifier) @name))) @def.function
(struct_specifier name: (type_identifier) @name body: (field_declaration_list)) @def.struct
(enum_specifier name: (type_identifier) @name body: (enumerator_list)) @def.enum
"#;

const CPP: &str = r#"
(function_definition declarator: (function_declarator declarator: (identifier) @name)) @def.function
(function_definition declarator: (function_declarator declarator: (qualified_identifier) @name)) @def.function
(function_definition declarator: (function_declarator declarator: (field_identifier) @name)) @def.method
(function_definition declarator: (pointer_declarator declarator: (function_declarator declarator: (identifier) @name))) @def.function
(class_specifier name: (type_identifier) @name body: (field_declaration_list)) @def.class
(struct_specifier name: (type_identifier) @name body: (field_declaration_list)) @def.struct
(enum_specifier name: (type_identifier) @name body: (enumerator_list)) @def.enum
(namespace_definition name: (namespace_identifier) @name) @def.namespace
"#;

const RUST: &str = r#"
(struct_item name: (type_identifier) @name) @def.struct
(enum_item name: (type_identifier) @name) @def.enum
(trait_item name: (type_identifier) @name) @def.trait
(impl_item type: (_) @name) @def.impl
(function_item name: (identifier) @name) @def.function
(function_signature_item name: (identifier) @name) @def.method
(mod_item name: (identifier) @name) @def.module
"#;

const JS: &str = r#"
(class_declaration name: (identifier) @name) @def.class
(function_declaration name: (identifier) @name) @def.function
(generator_function_declaration name: (identifier) @name) @def.function
(method_definition name: (property_identifier) @name) @def.method
(variable_declarator name: (identifier) @name value: [(arrow_function) (function_expression)]) @def.function
(pair key: (property_identifier) @name value: [(arrow_function) (function_expression)]) @def.method
(field_definition property: (property_identifier) @name value: [(arrow_function) (function_expression)]) @def.method
(assignment_expression left: (member_expression property: (property_identifier) @name) right: [(arrow_function) (function_expression)]) @def.function
"#;

const TS: &str = r#"
(class_declaration name: (type_identifier) @name) @def.class
(abstract_class_declaration name: (type_identifier) @name) @def.class
(interface_declaration name: (type_identifier) @name) @def.interface
(enum_declaration name: (identifier) @name) @def.enum
(function_declaration name: (identifier) @name) @def.function
(generator_function_declaration name: (identifier) @name) @def.function
(method_definition name: (property_identifier) @name) @def.method
(method_signature name: (property_identifier) @name) @def.method
(abstract_method_signature name: (property_identifier) @name) @def.method
(variable_declarator name: (identifier) @name value: [(arrow_function) (function_expression)]) @def.function
(pair key: (property_identifier) @name value: [(arrow_function) (function_expression)]) @def.method
(public_field_definition name: (property_identifier) @name value: [(arrow_function) (function_expression)]) @def.method
(assignment_expression left: (member_expression property: (property_identifier) @name) right: [(arrow_function) (function_expression)]) @def.function
(internal_module name: (identifier) @name) @def.namespace
"#;

/// 内側の関数をメソッドとみなす入れ物の種別。
const CONTAINERS: &[&str] = &["class", "struct", "interface", "trait", "impl", "enum"];

fn query(lang: &str) -> Option<&'static Query> {
    static CACHE: OnceLock<Vec<(&'static str, Query)>> = OnceLock::new();
    let all = CACHE.get_or_init(|| {
        [
            ("python", PYTHON),
            ("java", JAVA),
            ("c", C),
            ("cpp", CPP),
            ("rust", RUST),
            ("javascript", JS),
            ("typescript", TS),
            ("tsx", TS),
        ]
        .into_iter()
        .map(|(l, src)| {
            let grammar: Language = super::grammar(l).expect("対象言語の文法");
            let q = Query::new(&grammar, src)
                .unwrap_or_else(|e| panic!("{l} のアウトラインのクエリが不正: {e}"));
            (l, q)
        })
        .collect()
    });
    all.iter().find(|(l, _)| *l == lang).map(|(_, q)| q)
}

fn kind_name(capture: &str) -> Option<&'static str> {
    Some(match capture {
        "def.class" => "class",
        "def.interface" => "interface",
        "def.enum" => "enum",
        "def.struct" => "struct",
        "def.trait" => "trait",
        "def.impl" => "impl",
        "def.function" => "function",
        "def.method" => "method",
        "def.constructor" => "constructor",
        "def.namespace" => "namespace",
        "def.module" => "module",
        _ => return None,
    })
}

/// テキストのアウトラインを返す。対象外の言語なら None。
pub fn outline(lang: &str, text: &str) -> Option<Vec<Symbol>> {
    let tree = super::parse(lang, text)?;
    let q = query(lang)?;
    let names = q.capture_names();
    let idx = LineIndex::new(text);

    // (開始, 終了, 種別, 名前, 名前の範囲)
    let mut found: Vec<(usize, usize, &'static str, String, Range)> = Vec::new();
    let mut cursor = QueryCursor::new();
    let mut matches = cursor.matches(q, tree.root_node(), text.as_bytes());
    while let Some(m) = matches.next() {
        let mut def = None;
        let mut name = None;
        for cap in m.captures() {
            let cname = names[cap.index as usize];
            if cname == "name" {
                name = Some(cap.node);
            } else if let Some(k) = kind_name(cname) {
                def = Some((cap.node, k));
            }
        }
        let (Some((node, kind)), Some(name_node)) = (def, name) else {
            continue;
        };
        let Ok(name_text) = name_node.utf8_text(text.as_bytes()) else {
            continue;
        };
        let key = (node.start_byte(), node.end_byte());
        if found.iter().any(|f| (f.0, f.1) == key) {
            continue; // 同じ定義に複数のパターンが当たったときは最初の一つ
        }
        found.push((
            node.start_byte(),
            node.end_byte(),
            kind,
            name_text.split_whitespace().collect::<Vec<_>>().join(" "),
            idx.range(name_node.start_byte(), name_node.end_byte()),
        ));
    }

    // 外側から順に並べ、包含で親を決める
    found.sort_by(|a, b| a.0.cmp(&b.0).then(b.1.cmp(&a.1)));
    let mut out: Vec<Symbol> = Vec::with_capacity(found.len());
    let mut stack: Vec<(usize, usize)> = Vec::new(); // (id, 終了バイト)
    for (id, (start, end, kind, name, name_range)) in found.into_iter().enumerate() {
        while stack.last().is_some_and(|&(_, e)| e <= start) {
            stack.pop();
        }
        let parent = stack.last().map(|&(pid, _)| pid);
        let kind = match (kind, parent) {
            ("function", Some(pid)) if CONTAINERS.contains(&out[pid].kind) => "method",
            _ => kind,
        };
        out.push(Symbol {
            id,
            name,
            kind,
            range: idx.range(start, end),
            name_range,
            parent,
            depth: stack.len(),
        });
        stack.push((id, end));
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn summary(lang: &str, text: &str) -> Vec<(String, &'static str, usize)> {
        outline(lang, text)
            .unwrap()
            .into_iter()
            .map(|s| (s.name, s.kind, s.depth))
            .collect()
    }

    fn s(name: &str, kind: &'static str, depth: usize) -> (String, &'static str, usize) {
        (name.to_string(), kind, depth)
    }

    #[test]
    fn python_classes_methods_and_functions() {
        let src = "class PaymentService:\n    def __init__(self):\n        pass\n\n    def charge_card(self):\n        def helper():\n            pass\n\ndef main():\n    pass\n";
        assert_eq!(
            summary("python", src),
            vec![
                s("PaymentService", "class", 0),
                s("__init__", "method", 1),
                s("charge_card", "method", 1),
                s("helper", "function", 2),
                s("main", "function", 0),
            ]
        );
    }

    #[test]
    fn java_types_methods_and_constructors() {
        let src = "class A {\n  A() {}\n  void run() {}\n  interface Cb { void on(); }\n}\nenum E { X }\n";
        assert_eq!(
            summary("java", src),
            vec![
                s("A", "class", 0),
                s("A", "constructor", 1),
                s("run", "method", 1),
                s("Cb", "interface", 1),
                s("on", "method", 2),
                s("E", "enum", 0),
            ]
        );
    }

    #[test]
    fn c_functions_and_structs() {
        let src = "struct Point { int x; };\nint add(int a, int b) { return a + b; }\nchar *name(void) { return 0; }\nstruct Point p;\n";
        assert_eq!(
            summary("c", src),
            vec![
                s("Point", "struct", 0),
                s("add", "function", 0),
                s("name", "function", 0)
            ]
        );
    }

    #[test]
    fn cpp_namespaces_classes_and_out_of_class_methods() {
        let src = "namespace shop {\nclass Cart {\n public:\n  int size() { return 0; }\n};\nint Cart::total() { return 1; }\n}\n";
        assert_eq!(
            summary("cpp", src),
            vec![
                s("shop", "namespace", 0),
                s("Cart", "class", 1),
                s("size", "method", 2),
                s("Cart::total", "function", 1),
            ]
        );
    }

    #[test]
    fn rust_items_and_impl_methods() {
        let src = "mod m {\n  pub struct S;\n  impl S {\n    fn new() -> Self { S }\n  }\n  trait T { fn t(&self); }\n}\nfn main() {}\n";
        assert_eq!(
            summary("rust", src),
            vec![
                s("m", "module", 0),
                s("S", "struct", 1),
                s("S", "impl", 1),
                s("new", "method", 2),
                s("T", "trait", 1),
                s("t", "method", 2),
                s("main", "function", 0),
            ]
        );
    }

    #[test]
    fn positions_follow_the_convention() {
        let src = "# 日本語\ndef f():\n    pass\n";
        let syms = outline("python", src).unwrap();
        assert_eq!(syms[0].name_range.start.line, 2);
        assert_eq!(syms[0].name_range.start.col, 5);
        assert_eq!(syms[0].range.start.col, 1);
    }

    #[test]
    fn broken_code_still_yields_what_can_be_parsed() {
        let syms = outline("python", "def ok():\n    pass\n\ndef broken(:\n").unwrap();
        assert!(syms.iter().any(|s| s.name == "ok"));
    }

    #[test]
    fn unknown_language_is_none() {
        assert!(outline("markdown", "# x").is_none());
    }

    #[test]
    fn javascript_outline() {
        let src = "class Pane extends Base {\n  render() { draw(); }\n}\nfunction open(p) {}\nconst close = () => {};\nexport const pick = function () {};\nconst n = 1;\n";
        assert_eq!(
            summary("javascript", src),
            vec![
                ("Pane".into(), "class", 0),
                ("render".into(), "method", 1),
                ("open".into(), "function", 0),
                ("close".into(), "function", 0),
                ("pick".into(), "function", 0),
            ]
        );
    }

    #[test]
    fn js_functions_held_in_properties_fields_and_assignments() {
        // オブジェクトのプロパティ・クラスのフィールド・代入で持つ関数も、関数として拾う
        let src = "const api = {\n  focus: () => view.focus(),\n  open(t) {},\n  save: function () {},\n  n: 1,\n};\nclass C {\n  handle = () => {};\n}\nmodule.exports.run = function () {};\nobj.stop = () => {};\n";
        let got = summary("javascript", src);
        for want in [
            s("focus", "method", 0),
            s("open", "method", 0),
            s("save", "method", 0),
            s("C", "class", 0),
            s("handle", "method", 1),
            s("run", "function", 0),
            s("stop", "function", 0),
        ] {
            assert!(got.contains(&want), "{want:?} が無い: {got:?}");
        }
        assert!(
            !got.iter().any(|x| x.0 == "n"),
            "値のプロパティは拾わない: {got:?}"
        );
        let ts = summary(
            "typescript",
            "class D {\n  private onKey = (e: KeyboardEvent) => {};\n}\nconst o = { go: (x: number) => x };\n",
        );
        assert!(ts.contains(&s("onKey", "method", 1)), "{ts:?}");
        assert!(ts.contains(&s("go", "method", 0)), "{ts:?}");
    }

    #[test]
    fn typescript_and_tsx_outline() {
        let src = "interface Store { get(k: string): string; }\nabstract class Base { abstract run(): void; }\nclass Mem extends Base implements Store {\n  get(k: string) { return k; }\n}\nenum Mode { A }\nnamespace util { export function f() {} }\n";
        let s = summary("typescript", src);
        for want in [
            ("Store".to_string(), "interface", 0),
            ("get".to_string(), "method", 1),
            ("Base".to_string(), "class", 0),
            ("run".to_string(), "method", 1),
            ("Mem".to_string(), "class", 0),
            ("Mode".to_string(), "enum", 0),
            ("util".to_string(), "namespace", 0),
        ] {
            assert!(s.contains(&want), "{want:?} が無い: {s:?}");
        }
        let tsx = summary(
            "tsx",
            "export function App() { return <div onClick={go}>x</div>; }\n",
        );
        assert_eq!(tsx, vec![("App".into(), "function", 0)]);
    }
}
