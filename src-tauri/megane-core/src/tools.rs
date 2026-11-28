//! 道具層 C-04: 道具登録表を唯一の入口として持つ（D-04）。
//!
//! UI のボタン・アプリ内 AI・MCP は、すべてこの登録表の `call` を通って解析を呼ぶ。
//! 失敗と状態は共通の型 [`ToolError`] で返す（DESIGN §4.1）。

use serde::Serialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::PathBuf;

/// 道具の組（DESIGN §4）。MCP ではこの単位で公開を選ぶ。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Group {
    Analysis,
    Screen,
    Record,
    Handoff,
    Review,
}

/// 失敗と状態の共通型（DESIGN §4.1）。AI は `alternatives` を見て次の手を選ぶ。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ToolError {
    pub code: String,
    pub message: String,
    pub retryable: bool,
    pub alternatives: Vec<String>,
}

impl ToolError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
            retryable: false,
            alternatives: Vec::new(),
        }
    }

    pub fn invalid_input(message: impl Into<String>) -> Self {
        Self::new("invalid_input", message)
    }

    pub fn with_alternatives(mut self, alts: &[&str]) -> Self {
        self.alternatives = alts.iter().map(|s| s.to_string()).collect();
        self
    }
}

/// 道具を呼ぶときの文脈。プロジェクトのルートと、解析結果のキャッシュを持つ。
#[derive(Debug, Clone)]
pub struct Context {
    pub root: PathBuf,
    pub cache: std::sync::Arc<crate::symbols::OutlineCache>,
}

impl Context {
    pub fn new(root: PathBuf) -> Self {
        Self {
            root,
            cache: Default::default(),
        }
    }
}

/// 道具の説明（名前・組・説明・入力スキーマ）。AI に渡す一覧の元になる。
#[derive(Debug, Clone, Serialize)]
pub struct ToolSpec {
    pub name: String,
    pub group: Group,
    pub description: String,
    pub input_schema: Value,
}

type Handler = Box<dyn Fn(&Context, &Value) -> Result<Value, ToolError> + Send + Sync>;

/// 道具登録表。
#[derive(Default)]
pub struct Registry {
    tools: BTreeMap<String, (ToolSpec, Handler)>,
}

impl Registry {
    pub fn new() -> Self {
        Self::default()
    }

    /// 道具を登録する。同じ名前の二重登録は設計の誤りなので panic する。
    pub fn register<F>(&mut self, spec: ToolSpec, handler: F)
    where
        F: Fn(&Context, &Value) -> Result<Value, ToolError> + Send + Sync + 'static,
    {
        let name = spec.name.clone();
        let prev = self.tools.insert(name.clone(), (spec, Box::new(handler)));
        assert!(prev.is_none(), "道具 {name} が二重に登録された");
    }

    /// 道具を呼ぶ。未知の道具は `unknown_tool` を返す。
    pub fn call(&self, ctx: &Context, name: &str, input: &Value) -> Result<Value, ToolError> {
        let (_, handler) = self.tools.get(name).ok_or_else(|| {
            ToolError::new("unknown_tool", format!("道具 {name} は登録されていない"))
        })?;
        if !input.is_object() {
            return Err(ToolError::invalid_input("入力はオブジェクトで渡す"));
        }
        handler(ctx, input)
    }

    /// 指定した組の道具の説明を返す（名前順）。MCP の公開範囲の絞り込みに使う。
    pub fn specs(&self, groups: &[Group]) -> Vec<&ToolSpec> {
        self.tools
            .values()
            .map(|(spec, _)| spec)
            .filter(|spec| groups.contains(&spec.group))
            .collect()
    }
}

/// 既定の道具を登録した登録表。道具が増えたらここに足す。
pub fn default_registry() -> Registry {
    let mut reg = Registry::new();
    reg.register(
        ToolSpec {
            name: "list_files".into(),
            group: Group::Analysis,
            description: "プロジェクトのファイルと言語を列挙する（.gitignore に従う）".into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "ルートからの相対パス。省略時はルート" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 5000 },
                    "cursor": { "type": "string" }
                }
            }),
        },
        crate::files::list_files_tool,
    );
    reg.register(
        ToolSpec {
            name: "get_outline".into(),
            group: Group::Analysis,
            description: "ファイル内のクラス・関数・メソッドなどを入れ子の木として返す".into(),
            input_schema: json!({
                "type": "object",
                "properties": { "path": { "type": "string", "description": "ルートからの相対パス" } },
                "required": ["path"]
            }),
        },
        crate::symbols::get_outline_tool,
    );
    reg.register(
        ToolSpec {
            name: "search_symbols".into(),
            group: Group::Analysis,
            description: "ワークスペースのシンボルを名前で検索する（部分一致・大小無視）".into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "query": { "type": "string" },
                    "kinds": { "type": "array", "items": { "type": "string" } },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 500 }
                },
                "required": ["query"]
            }),
        },
        crate::symbols::search_symbols_tool,
    );
    reg.register(
        ToolSpec {
            name: "read_code".into(),
            group: Group::Analysis,
            description:
                "ファイルの指定範囲を行番号付きで返す（本文を返した範囲を content_ranges に添える）"
                    .into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "start_line": { "type": "integer", "minimum": 1 },
                    "end_line": { "type": "integer", "minimum": 1 }
                },
                "required": ["path"]
            }),
        },
        crate::text::read_code_tool,
    );
    reg.register(
        ToolSpec {
            name: "search_text".into(),
            group: Group::Analysis,
            description: "正規表現でプロジェクト横断のテキスト検索をする（.gitignore に従う）"
                .into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "pattern": { "type": "string" },
                    "path": { "type": "string" },
                    "case_insensitive": { "type": "boolean" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 5000 }
                },
                "required": ["pattern"]
            }),
        },
        crate::text::search_text_tool,
    );
    let target_props = json!({
        "symbol_id": { "type": "string", "description": "path#行:列（search_symbols などが返す）" },
        "path": { "type": "string" },
        "line": { "type": "integer", "minimum": 1 },
        "col": { "type": "integer", "minimum": 1 },
        "name": { "type": "string" }
    });
    let with = |extra: Value| {
        let mut p = target_props.clone();
        p.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        json!({ "type": "object", "properties": p })
    };
    reg.register(
        ToolSpec {
            name: "goto_definition".into(),
            group: Group::Analysis,
            description: "位置または名前から定義の候補を返す（構文推定は確信度つき）".into(),
            input_schema: with(json!({})),
        },
        crate::relations::goto_definition_tool,
    );
    reg.register(
        ToolSpec {
            name: "find_references".into(),
            group: Group::Analysis,
            description: "シンボルの参照箇所を前後の文脈つきで返す".into(),
            input_schema: with(
                json!({ "limit": { "type": "integer", "minimum": 1, "maximum": 2000 } }),
            ),
        },
        crate::relations::find_references_tool,
    );
    reg.register(
        ToolSpec {
            name: "call_hierarchy".into(),
            group: Group::Analysis,
            description: "呼び出し元／呼び出し先をノードと辺のグラフで返す".into(),
            input_schema: with(json!({
                "direction": { "enum": ["incoming", "outgoing"] },
                "depth": { "type": "integer", "minimum": 1, "maximum": 6 },
                "min_confidence": { "type": "number", "minimum": 0, "maximum": 1 },
                "relations": { "type": "array", "items": { "enum": ["direct", "member"] } }
            })),
        },
        crate::relations::call_hierarchy_tool,
    );
    reg.register(
        ToolSpec {
            name: "type_hierarchy".into(),
            group: Group::Analysis,
            description: "親型／子型をノードと辺のグラフで返す".into(),
            input_schema: with(json!({
                "direction": { "enum": ["supertypes", "subtypes"] },
                "depth": { "type": "integer", "minimum": 1, "maximum": 6 },
                "min_confidence": { "type": "number", "minimum": 0, "maximum": 1 }
            })),
        },
        crate::relations::type_hierarchy_tool,
    );
    reg.register(
        ToolSpec {
            name: "list_notes".into(),
            group: Group::Record,
            description: "ピン（位置・抜粋・メモ）と、今のファイルとの照合（same / moved / changed / missing）を返す".into(),
            input_schema: json!({ "type": "object", "properties": {} }),
        },
        crate::notes::list_notes_tool,
    );
    reg.register(
        ToolSpec {
            name: "add_note".into(),
            group: Group::Record,
            description:
                "位置をピンで留めてメモを添える。AI が足したピンは利用者が確認するまで未確認になる"
                    .into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "ルートからの相対パス" },
                    "start_line": { "type": "integer", "minimum": 1 },
                    "end_line": { "type": "integer", "minimum": 1 },
                    "memo": { "type": "string", "maxLength": 2000 }
                },
                "required": ["path", "start_line"]
            }),
        },
        crate::notes::add_note_tool,
    );
    reg
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ctx() -> Context {
        Context::new(PathBuf::from("."))
    }

    fn spec(name: &str, group: Group) -> ToolSpec {
        ToolSpec {
            name: name.into(),
            group,
            description: String::new(),
            input_schema: json!({"type": "object"}),
        }
    }

    #[test]
    fn calls_registered_tool() {
        let mut reg = Registry::new();
        reg.register(spec("echo", Group::Analysis), |_, input| Ok(input.clone()));
        let out = reg.call(&ctx(), "echo", &json!({"a": 1})).unwrap();
        assert_eq!(out, json!({"a": 1}));
    }

    #[test]
    fn unknown_tool_is_an_error_with_code() {
        let reg = Registry::new();
        let err = reg.call(&ctx(), "nope", &json!({})).unwrap_err();
        assert_eq!(err.code, "unknown_tool");
    }

    #[test]
    fn non_object_input_is_rejected() {
        let mut reg = Registry::new();
        reg.register(spec("echo", Group::Analysis), |_, input| Ok(input.clone()));
        let err = reg.call(&ctx(), "echo", &json!([1, 2])).unwrap_err();
        assert_eq!(err.code, "invalid_input");
    }

    #[test]
    #[should_panic(expected = "二重に登録")]
    fn duplicate_registration_panics() {
        let mut reg = Registry::new();
        reg.register(spec("x", Group::Analysis), |_, _| Ok(json!({})));
        reg.register(spec("x", Group::Analysis), |_, _| Ok(json!({})));
    }

    #[test]
    fn specs_filters_by_group() {
        let mut reg = Registry::new();
        reg.register(spec("a", Group::Analysis), |_, _| Ok(json!({})));
        reg.register(spec("s", Group::Screen), |_, _| Ok(json!({})));
        reg.register(spec("h", Group::Handoff), |_, _| Ok(json!({})));
        let names: Vec<_> = reg
            .specs(&[Group::Analysis, Group::Record])
            .iter()
            .map(|s| s.name.clone())
            .collect();
        assert_eq!(names, vec!["a"]);
    }

    #[test]
    fn default_registry_has_list_files_in_analysis_group() {
        let reg = default_registry();
        let names: Vec<_> = reg
            .specs(&[Group::Analysis])
            .iter()
            .map(|s| s.name.clone())
            .collect();
        assert!(names.contains(&"list_files".to_string()));
    }
}
