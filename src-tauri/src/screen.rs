//! 画面の道具（FR-13, DESIGN §4 の「画面」の組）: AI が位置を開いて強調する。
//! 道具は登録表を通るが、実際の表示は GUI へのイベント（ai-open）で行う。

use megane_core::tools::{Context, Group, Registry, ToolError, ToolSpec};
use serde_json::{json, Value};
use std::sync::OnceLock;

/// GUI に知らせる口（起動時に一度だけ入る）。無ければ「未接続」を返す。
pub type Notify = Box<dyn Fn(&Value) + Send + Sync>;
static NOTIFY: OnceLock<Notify> = OnceLock::new();

pub fn connect(f: Notify) {
    let _ = NOTIFY.set(f);
}

/// 入力を確かめて、開く位置を返す。パスはルートの中にあり、送信除外の対象でないこと。
pub fn parse_open(ctx: &Context, input: &Value) -> Result<Value, ToolError> {
    let path = input["path"]
        .as_str()
        .ok_or_else(|| ToolError::invalid_input("path が要る"))?;
    let full = megane_core::paths::resolve_in_root(&ctx.root, path)?;
    if !full.is_file() {
        return Err(ToolError::new("not_found", format!("{path} は無い")));
    }
    if megane_core::exclusion::Exclusion::default().is_excluded(path) {
        return Err(ToolError::new(
            "excluded",
            format!("{path} は送信除外の対象"),
        ));
    }
    let line = input["line"].as_u64().unwrap_or(1).max(1);
    let end = input["end_line"].as_u64().unwrap_or(line).max(line);
    Ok(json!({ "path": path, "line": line, "end_line": end }))
}

fn open_location(ctx: &Context, input: &Value) -> Result<Value, ToolError> {
    let at = parse_open(ctx, input)?;
    let notify = NOTIFY
        .get()
        .ok_or_else(|| ToolError::new("not_connected", "画面に接続していない"))?;
    notify(&at);
    Ok(json!({ "opened": at }))
}

pub fn register(reg: &mut Registry) {
    reg.register(
        ToolSpec {
            name: "open_location".into(),
            group: Group::Screen,
            description:
                "利用者の画面で、その位置を開いて行を強調する。説明している箇所を見せたいときに使う"
                    .into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "ルートからの相対パス" },
                    "line": { "type": "integer", "minimum": 1 },
                    "end_line": { "type": "integer", "minimum": 1 }
                },
                "required": ["path", "line"]
            }),
        },
        open_location,
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_path_and_range() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("a.py"), "x\n").unwrap();
        std::fs::write(d.path().join(".env"), "K=1\n").unwrap();
        let ctx = Context::new(d.path().to_path_buf());
        let ok = parse_open(&ctx, &json!({ "path": "a.py", "line": 3, "end_line": 1 })).unwrap();
        assert_eq!(ok, json!({ "path": "a.py", "line": 3, "end_line": 3 }));
        assert_eq!(
            parse_open(&ctx, &json!({ "path": "b.py", "line": 1 }))
                .unwrap_err()
                .code,
            "not_found"
        );
        assert_eq!(
            parse_open(&ctx, &json!({ "path": ".env", "line": 1 }))
                .unwrap_err()
                .code,
            "excluded"
        );
        assert!(parse_open(&ctx, &json!({ "path": "../a.py", "line": 1 })).is_err());
        assert_eq!(
            parse_open(&ctx, &json!({ "line": 1 })).unwrap_err().code,
            "invalid_input"
        );
    }
}
