//! AI エージェントループの中核（C-08, FR-10/11/36/39）。HTTP は Transport として差し替える。
//!
//! 1ターンの流れ: 送信 → ストリーミングで本文と道具呼び出しを受ける → 道具を実行
//! （送信除外を掛け、不信データとして区切って返す）→ 繰り返し → 回答の引用を照合する。
//! 本文を返した範囲（content_ranges）は会話を通して貯め、引用の照合の相手にする。

use crate::citations::{self, Citation, ContentRange, Provenance};
use crate::exclusion::Exclusion;
use crate::fence;
use crate::tools::{Context, Group, Registry, ToolError};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;

/// アプリ内 AI に渡す道具の組（DESIGN §4）。画面操作は別に足す。
pub const AI_GROUPS: &[Group] = &[Group::Analysis, Group::Record, Group::Screen];
/// 道具の結果として AI に渡す文字数の上限（大きすぎる結果は切る）。
const MAX_TOOL_CHARS: usize = 20_000;

pub fn system_prompt() -> String {
    format!(
        "あなたは、利用者と一緒にソースコードを読むアシスタントです。日本語で簡潔に答えます。\n\
         推測でコードを語らず、道具（read_code・call_hierarchy など）で確かめてから答えます。\n\
         根拠の位置は必ず `path:開始行-終了行`（1行なら `path:行`）の形で書きます。パスはプロジェクトのルートからの相対で、区切りは / です。\n\
         引用してよいのは、道具が本文を返した範囲だけです。読んでいない行を引用しないでください。\n\
         構文推定（precision: syntactic）の結果は名前の一致による推定なので、確信度とあわせて伝えます。\n{}",
        fence::POLICY
    )
}

/// OpenAI 形式の道具の定義（登録表から作る）。
pub fn tool_definitions(reg: &Registry) -> Vec<Value> {
    reg.specs(AI_GROUPS)
        .into_iter()
        .map(|s| {
            json!({
                "type": "function",
                "function": { "name": s.name, "description": s.description, "parameters": s.input_schema }
            })
        })
        .collect()
}

/// SSE の行を JSON のイベントにする（`data:` 以外とコメント行は飛ばす）。
#[derive(Default)]
pub struct SseParser {
    buf: String,
}

impl SseParser {
    pub fn push(&mut self, chunk: &str) -> Vec<Value> {
        self.buf.push_str(chunk);
        let mut out = Vec::new();
        while let Some(nl) = self.buf.find('\n') {
            let line: String = self.buf.drain(..=nl).collect();
            let line = line.trim();
            let Some(data) = line.strip_prefix("data:") else {
                continue;
            };
            let data = data.trim();
            if data == "[DONE]" || data.is_empty() {
                continue;
            }
            if let Ok(v) = serde_json::from_str(data) {
                out.push(v);
            }
        }
        out
    }
}

/// 送受信の口。`stream` は要求を送り、受けた SSE の各イベント（JSON）を `on_event` に渡す。
pub trait Transport {
    fn stream(
        &mut self,
        request: &Value,
        on_event: &mut dyn FnMut(&Value),
    ) -> Result<(), ToolError>;
}

/// 画面に知らせる出来事。
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum UiEvent {
    Text {
        delta: String,
    },
    ToolStart {
        name: String,
        arguments: Value,
    },
    ToolEnd {
        name: String,
        ok: bool,
        summary: String,
    },
    /// 利用者に知らせること（送信除外で添えなかった・落としたなど）。AI には送らない
    Notice {
        text: String,
    },
}

#[derive(Debug, Clone, Serialize)]
pub struct ToolLog {
    pub name: String,
    pub arguments: Value,
    pub ok: bool,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct CheckedCitation {
    #[serde(flatten)]
    pub citation: Citation,
    pub provenance: Provenance,
}

#[derive(Debug, Clone, Serialize)]
pub struct TurnResult {
    pub answer: String,
    pub citations: Vec<CheckedCitation>,
    pub tools: Vec<ToolLog>,
    pub rounds: usize,
    /// 上限で止めたときの理由（NFR-12）
    pub stopped: Option<String>,
    pub usage: Value,
}

/// 1回の質問あたりの上限（NFR-12）。設定画面で変えられる。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(default)]
pub struct Limits {
    pub max_tool_calls: usize,
    pub max_rounds: usize,
    /// 入力と出力のトークンの合計（往復をまたいだ累計）。超えたら次の往復を始めない
    pub max_tokens: u64,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            max_tool_calls: 20,
            max_rounds: 8,
            max_tokens: 200_000,
        }
    }
}

impl Limits {
    /// 範囲の外の値を、使える範囲に収める（設定ファイルを手で書き換えられても暴走しない）。
    pub fn clamped(self) -> Self {
        Self {
            max_tool_calls: self.max_tool_calls.clamp(1, 200),
            max_rounds: self.max_rounds.clamp(1, 50),
            max_tokens: self.max_tokens.clamp(1_000, 5_000_000),
        }
    }
}

/// 往復ごとの usage を足し合わせる（OpenRouter は往復ごとに返す）。
fn add_usage(total: &mut Value, u: &Value) {
    if total.is_null() {
        *total = json!({ "prompt_tokens": 0, "completion_tokens": 0, "cost": 0.0 });
    }
    for k in ["prompt_tokens", "completion_tokens"] {
        let v = total[k].as_u64().unwrap_or(0) + u[k].as_u64().unwrap_or(0);
        total[k] = json!(v);
    }
    let cost = total["cost"].as_f64().unwrap_or(0.0) + u["cost"].as_f64().unwrap_or(0.0);
    total["cost"] = json!(cost);
}

fn total_tokens(u: &Value) -> u64 {
    u["prompt_tokens"].as_u64().unwrap_or(0) + u["completion_tokens"].as_u64().unwrap_or(0)
}

/// 会話の状態（履歴と、これまでに道具が本文を返した範囲）。
#[derive(Default)]
pub struct Conversation {
    pub messages: Vec<Value>,
    pub ranges: Vec<ContentRange>,
    /// これまでの回答の引用（依頼文の根拠の候補。FR-22）
    pub citations: Vec<CheckedCitation>,
}

/// エディタの文脈（FR-39）。選択範囲の本文は送信除外を通してから渡す。
#[derive(Debug, Clone, Default, serde::Deserialize)]
pub struct EditorContext {
    pub path: Option<String>,
    pub line: Option<usize>,
    pub col: Option<usize>,
    pub selection: Option<String>,
    pub selection_start_line: Option<usize>,
}

fn summarize(name: &str, out: &Value) -> String {
    if let Some(t) = out.get("total") {
        return format!("{name}: {t} 件");
    }
    if let Some(n) = out.get("nodes").and_then(Value::as_array) {
        return format!("{name}: ノード {} 件", n.len());
    }
    if let (Some(a), Some(b)) = (out.get("start_line"), out.get("end_line")) {
        return format!("{name}: {a}-{b} 行");
    }
    format!("{name}: 完了")
}

fn user_message(
    text: &str,
    ctx_editor: Option<&EditorContext>,
    ex: &Exclusion,
    conv: &mut Conversation,
) -> String {
    let Some(e) = ctx_editor else {
        return text.to_string();
    };
    let mut msg = String::new();
    if let Some(p) = &e.path {
        if ex.is_excluded(p) {
            msg.push_str("（開いているファイルは送信除外の対象なので、文脈は添えない）\n");
        } else {
            msg.push_str(&format!(
                "エディタの文脈: {} 行 {} 列\n",
                p,
                e.line.unwrap_or(1)
            ));
            if let (Some(sel), Some(start)) = (&e.selection, e.selection_start_line) {
                if !sel.is_empty() {
                    let end = start + sel.lines().count().max(1) - 1;
                    conv.ranges.push(ContentRange {
                        path: p.clone(),
                        start_line: start,
                        end_line: end,
                        hash: crate::text::content_hash(sel),
                    });
                    msg.push_str(&format!("選択範囲 {p}:{start}-{end}:\n"));
                    msg.push_str(&fence::wrap("editor_selection", sel, &fence::new_nonce()));
                    msg.push('\n');
                }
            }
        }
    }
    msg.push_str(text);
    msg
}

/// 1ターンを実行する。
#[allow(clippy::too_many_arguments)]
pub fn run_turn(
    transport: &mut dyn Transport,
    reg: &Registry,
    ctx: &Context,
    ex: &Exclusion,
    model: &str,
    conv: &mut Conversation,
    user_text: &str,
    editor: Option<&EditorContext>,
    limits: Limits,
    on_ui: &mut dyn FnMut(UiEvent),
) -> Result<TurnResult, ToolError> {
    if conv.messages.is_empty() {
        conv.messages
            .push(json!({ "role": "system", "content": system_prompt() }));
    }
    if let Some(p) = editor.and_then(|e| e.path.as_deref()) {
        if ex.is_excluded(p) {
            on_ui(UiEvent::Notice {
                text: format!(
                    "{p} は送信除外の対象なので、開いている位置と選択は AI に添えなかった"
                ),
            });
        }
    }
    let content = user_message(user_text, editor, ex, conv);
    conv.messages
        .push(json!({ "role": "user", "content": content }));
    let tools = tool_definitions(reg);
    let mut log: Vec<ToolLog> = Vec::new();
    let mut answer = String::new();
    let mut usage = Value::Null;
    let mut stopped = None;
    let mut rounds = 0;

    loop {
        rounds += 1;
        let request = json!({
            "model": model,
            "stream": true,
            "messages": conv.messages,
            "tools": tools,
            "provider": { "require_parameters": true },
            "usage": { "include": true },
        });
        let mut text = String::new();
        let mut calls: BTreeMap<u64, (Option<String>, Option<String>, String)> = BTreeMap::new();
        transport.stream(&request, &mut |ev| {
            if let Some(u) = ev.get("usage").filter(|u| !u.is_null()) {
                add_usage(&mut usage, u);
            }
            let Some(delta) = ev["choices"][0].get("delta") else {
                return;
            };
            if let Some(t) = delta.get("content").and_then(Value::as_str) {
                text.push_str(t);
                on_ui(UiEvent::Text {
                    delta: t.to_string(),
                });
            }
            for tc in delta
                .get("tool_calls")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                let idx = tc.get("index").and_then(Value::as_u64).unwrap_or(0);
                let e = calls.entry(idx).or_insert((None, None, String::new()));
                if let Some(id) = tc.get("id").and_then(Value::as_str) {
                    e.0 = Some(id.to_string());
                }
                if let Some(n) = tc["function"].get("name").and_then(Value::as_str) {
                    e.1 = Some(n.to_string());
                }
                if let Some(a) = tc["function"].get("arguments").and_then(Value::as_str) {
                    e.2.push_str(a);
                }
            }
        })?;
        answer.push_str(&text);

        if calls.is_empty() {
            conv.messages
                .push(json!({ "role": "assistant", "content": text }));
            break;
        }
        let tool_calls: Vec<Value> = calls
            .values()
            .enumerate()
            .map(|(i, (id, name, args))| {
                json!({
                    "id": id.clone().unwrap_or_else(|| format!("call_{rounds}_{i}")),
                    "type": "function",
                    "function": { "name": name.clone().unwrap_or_default(), "arguments": args },
                })
            })
            .collect();
        conv.messages
            .push(json!({ "role": "assistant", "content": text, "tool_calls": tool_calls }));

        for tc in &tool_calls {
            let id = tc["id"].as_str().unwrap_or_default().to_string();
            let name = tc["function"]["name"]
                .as_str()
                .unwrap_or_default()
                .to_string();
            let args: Value =
                serde_json::from_str(tc["function"]["arguments"].as_str().unwrap_or("{}"))
                    .unwrap_or_else(|_| json!({}));
            let body = if log.len() >= limits.max_tool_calls {
                stopped = Some(format!(
                    "道具呼び出しの上限（{} 回）に達した",
                    limits.max_tool_calls
                ));
                json!({ "error": { "code": "limit_reached", "message": "道具呼び出しの上限に達した。ここまでの情報で答えること" } })
                    .to_string()
            } else {
                on_ui(UiEvent::ToolStart {
                    name: name.clone(),
                    arguments: args.clone(),
                });
                let res = reg.call(ctx, &name, &args).and_then(|mut out| {
                    let dropped = ex.sanitize(&mut out)?;
                    Ok((out, dropped))
                });
                let (ok, summary, text) = match res {
                    Ok((out, dropped)) => {
                        if let Some(rs) = out.get("content_ranges").and_then(Value::as_array) {
                            for r in rs {
                                if let Ok(cr) = serde_json::from_value::<ContentRange>(r.clone()) {
                                    conv.ranges.push(cr);
                                }
                            }
                        }
                        let mut s = out.to_string();
                        if s.len() > MAX_TOOL_CHARS {
                            let cut = (0..=MAX_TOOL_CHARS)
                                .rev()
                                .find(|i| s.is_char_boundary(*i))
                                .unwrap_or(0);
                            s.truncate(cut);
                            s.push_str("…（長すぎるので切った。limit や範囲を絞って呼び直すこと）");
                        }
                        let mut sum = summarize(&name, &out);
                        if dropped > 0 {
                            sum.push_str(&format!("（送信除外で {dropped} 箇所を落とした）"));
                            on_ui(UiEvent::Notice {
                                text: format!(
                                    "{name} の結果から、送信除外の対象を AI に渡さなかった（{dropped} 箇所）"
                                ),
                            });
                        }
                        (true, sum, s)
                    }
                    Err(e) => (
                        false,
                        format!("{name}: {} — {}", e.code, e.message),
                        json!({ "error": e }).to_string(),
                    ),
                };
                on_ui(UiEvent::ToolEnd {
                    name: name.clone(),
                    ok,
                    summary: summary.clone(),
                });
                log.push(ToolLog {
                    name: name.clone(),
                    arguments: args,
                    ok,
                    summary,
                });
                fence::wrap(&name, &text, &fence::new_nonce())
            };
            conv.messages
                .push(json!({ "role": "tool", "tool_call_id": id, "content": body }));
        }
        if rounds >= limits.max_rounds {
            stopped = Some(format!("往復の上限（{} 回）に達した", limits.max_rounds));
            break;
        }
        if total_tokens(&usage) >= limits.max_tokens {
            stopped = Some(format!(
                "トークンの上限（{} トークン）に達した",
                limits.max_tokens
            ));
            break;
        }
    }

    let current = |r: &ContentRange| -> Option<String> {
        let (_, text) = crate::files::read_text(ctx, &r.path).ok()?;
        let lines: Vec<&str> = text.lines().collect();
        let slice = lines.get(r.start_line.checked_sub(1)?..r.end_line.min(lines.len()))?;
        Some(crate::text::content_hash(&slice.join("\n")))
    };
    let checked = citations::extract(&answer)
        .into_iter()
        .map(|c| {
            let provenance = citations::check(&c, &conv.ranges, current);
            CheckedCitation {
                citation: c,
                provenance,
            }
        })
        .collect::<Vec<_>>();
    conv.citations.extend(checked.iter().cloned());
    Ok(TurnResult {
        answer,
        citations: checked,
        tools: log,
        rounds,
        stopped,
        usage,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::default_registry;
    use std::fs;

    /// 台本どおりの SSE を返す偽の送受信。送られた要求も記録する。
    struct Script {
        rounds: Vec<Vec<Value>>,
        requests: Vec<Value>,
    }
    impl Transport for Script {
        fn stream(
            &mut self,
            request: &Value,
            on_event: &mut dyn FnMut(&Value),
        ) -> Result<(), ToolError> {
            self.requests.push(request.clone());
            let evs = if self.rounds.is_empty() {
                vec![]
            } else {
                self.rounds.remove(0)
            };
            for e in &evs {
                on_event(e);
            }
            Ok(())
        }
    }

    fn text(t: &str) -> Value {
        json!({ "choices": [ { "delta": { "content": t } } ] })
    }
    fn call(idx: u64, id: Option<&str>, name: Option<&str>, args: &str) -> Value {
        let mut f = json!({ "arguments": args });
        if let Some(n) = name {
            f["name"] = json!(n);
        }
        let mut tc = json!({ "index": idx, "function": f });
        if let Some(i) = id {
            tc["id"] = json!(i);
        }
        json!({ "choices": [ { "delta": { "tool_calls": [tc] } } ] })
    }

    fn project() -> (tempfile::TempDir, Context) {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            dir.path().join("svc.py"),
            "def charge():\n    pay()\n\ndef pay():\n    pass\n",
        )
        .unwrap();
        fs::write(dir.path().join(".env"), "SECRET=1\n").unwrap();
        let ctx = Context::new(dir.path().to_path_buf());
        (dir, ctx)
    }

    #[test]
    fn sse_parser_handles_split_lines_comments_and_done() {
        let mut p = SseParser::default();
        assert!(p.push(": OPENROUTER PROCESSING\n\ndata: {\"a\"").is_empty());
        let evs = p.push(":1}\ndata: [DONE]\n");
        assert_eq!(evs, vec![json!({"a": 1})]);
    }

    #[test]
    fn tool_call_is_assembled_executed_fenced_and_citation_is_checked() {
        let (_d, ctx) = project();
        let reg = default_registry();
        let mut t = Script {
            rounds: vec![
                vec![
                    call(0, Some("c1"), Some("read_code"), "{\"path\":\"svc"),
                    call(0, None, None, ".py\",\"start_line\":1,\"end_line\":2}"),
                ],
                vec![
                    text("charge は pay を呼ぶ（svc.py:1-2）。"),
                    text("gw は不明（gw.py:5）。"),
                ],
            ],
            requests: vec![],
        };
        let mut ui = Vec::new();
        let mut conv = Conversation::default();
        let r = run_turn(
            &mut t,
            &reg,
            &ctx,
            &Exclusion::default(),
            "m",
            &mut conv,
            "charge は？",
            None,
            Limits::default(),
            &mut |e| ui.push(e),
        )
        .unwrap();
        assert_eq!(r.rounds, 2);
        assert_eq!(r.tools.len(), 1);
        assert!(r.tools[0].ok);
        assert_eq!(r.citations.len(), 2);
        assert_eq!(r.citations[0].provenance, Provenance::Supported);
        assert_eq!(r.citations[1].provenance, Provenance::Unsupported);
        // 道具の結果は区切られて AI に渡る
        let tool_msg = conv.messages.iter().find(|m| m["role"] == "tool").unwrap();
        assert!(tool_msg["content"]
            .as_str()
            .unwrap()
            .starts_with("<untrusted-data id=\""));
        // 2回目の要求には道具の結果が含まれる
        assert_eq!(t.requests.len(), 2);
        assert!(t.requests[0]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .any(|d| d["function"]["name"] == "call_hierarchy"));
        assert!(ui
            .iter()
            .any(|e| matches!(e, UiEvent::ToolEnd { ok: true, .. })));
    }

    #[test]
    fn excluded_files_are_not_given_to_the_ai() {
        let (_d, ctx) = project();
        let reg = default_registry();
        let mut t = Script {
            rounds: vec![
                vec![call(
                    0,
                    Some("c1"),
                    Some("read_code"),
                    "{\"path\":\".env\"}",
                )],
                vec![text("読めなかった")],
            ],
            requests: vec![],
        };
        let mut conv = Conversation::default();
        let r = run_turn(
            &mut t,
            &reg,
            &ctx,
            &Exclusion::default(),
            "m",
            &mut conv,
            "env は？",
            None,
            Limits::default(),
            &mut |_| {},
        )
        .unwrap();
        assert!(!r.tools[0].ok);
        let tool_msg = conv.messages.iter().find(|m| m["role"] == "tool").unwrap()["content"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(tool_msg.contains("excluded"));
        assert!(!tool_msg.contains("SECRET"));
    }

    #[test]
    fn exclusions_are_told_to_the_user() {
        let (d, ctx) = project();
        // 隠しファイルでない除外の対象（.env は検索に出ないので、検索から落ちる例にならない）
        fs::write(d.path().join("secrets.yaml"), "token: SECRET=2\n").unwrap();
        let reg = default_registry();
        // 検索の結果から secrets.yaml が落ちたことと、開いているファイルが除外だったことを、画面に知らせる
        let mut t = Script {
            rounds: vec![
                vec![call(
                    0,
                    Some("c1"),
                    Some("search_text"),
                    "{\"pattern\":\"SECRET\"}",
                )],
                vec![text("見つからない")],
            ],
            requests: vec![],
        };
        let mut conv = Conversation::default();
        let ed = EditorContext {
            path: Some(".env".into()),
            ..Default::default()
        };
        let mut events = Vec::new();
        run_turn(
            &mut t,
            &reg,
            &ctx,
            &Exclusion::default(),
            "m",
            &mut conv,
            "秘密は？",
            Some(&ed),
            Limits::default(),
            &mut |e| events.push(e),
        )
        .unwrap();
        let notices: Vec<String> = events
            .iter()
            .filter_map(|e| match e {
                UiEvent::Notice { text } => Some(text.clone()),
                _ => None,
            })
            .collect();
        assert!(
            notices
                .iter()
                .any(|n| n.contains(".env") && n.contains("添えなかった")),
            "{notices:?}"
        );
        assert!(
            notices
                .iter()
                .any(|n| n.contains("search_text") && n.contains("箇所")),
            "{notices:?}"
        );
        assert!(events.iter().any(
            |e| matches!(e, UiEvent::ToolEnd { summary, .. } if summary.contains("送信除外で"))
        ));
        let tool_msg = conv.messages.iter().find(|m| m["role"] == "tool").unwrap()["content"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(!tool_msg.contains("SECRET=2"));
    }

    #[test]
    fn limits_stop_the_loop() {
        let (_d, ctx) = project();
        let reg = default_registry();
        let looping: Vec<Vec<Value>> = (0..5)
            .map(|i| vec![call(0, Some(&format!("c{i}")), Some("list_files"), "{}")])
            .collect();
        let mut t = Script {
            rounds: looping,
            requests: vec![],
        };
        let mut conv = Conversation::default();
        let r = run_turn(
            &mut t,
            &reg,
            &ctx,
            &Exclusion::default(),
            "m",
            &mut conv,
            "x",
            None,
            Limits {
                max_tool_calls: 10,
                max_rounds: 3,
                ..Default::default()
            },
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(r.rounds, 3);
        assert!(r.stopped.unwrap().contains("往復の上限"));
        let mut t = Script {
            rounds: vec![
                vec![
                    call(0, Some("a"), Some("list_files"), "{}"),
                    call(1, Some("b"), Some("list_files"), "{}"),
                ],
                vec![text("ok")],
            ],
            requests: vec![],
        };
        let mut conv = Conversation::default();
        let r = run_turn(
            &mut t,
            &reg,
            &ctx,
            &Exclusion::default(),
            "m",
            &mut conv,
            "x",
            None,
            Limits {
                max_tool_calls: 1,
                max_rounds: 5,
                ..Default::default()
            },
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(r.tools.len(), 1);
        assert!(r.stopped.unwrap().contains("道具呼び出しの上限"));
    }

    #[test]
    fn editor_selection_counts_as_provenance_and_excluded_files_add_no_context() {
        let (_d, ctx) = project();
        let reg = default_registry();
        let mut t = Script {
            rounds: vec![vec![text("選択の pay() は svc.py:2 です。")]],
            requests: vec![],
        };
        let mut conv = Conversation::default();
        let ed = EditorContext {
            path: Some("svc.py".into()),
            line: Some(2),
            col: Some(5),
            selection: Some("    pay()".into()),
            selection_start_line: Some(2),
        };
        let r = run_turn(
            &mut t,
            &reg,
            &ctx,
            &Exclusion::default(),
            "m",
            &mut conv,
            "これは？",
            Some(&ed),
            Limits::default(),
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(r.citations[0].provenance, Provenance::Supported);
        let user = conv.messages.iter().find(|m| m["role"] == "user").unwrap()["content"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(user.contains("<untrusted-data"));

        let mut t = Script {
            rounds: vec![vec![text("x")]],
            requests: vec![],
        };
        let mut conv = Conversation::default();
        let ed = EditorContext {
            path: Some(".env".into()),
            selection: Some("SECRET=1".into()),
            selection_start_line: Some(1),
            ..Default::default()
        };
        run_turn(
            &mut t,
            &reg,
            &ctx,
            &Exclusion::default(),
            "m",
            &mut conv,
            "x",
            Some(&ed),
            Limits::default(),
            &mut |_| {},
        )
        .unwrap();
        let user = conv.messages.iter().find(|m| m["role"] == "user").unwrap()["content"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(!user.contains("SECRET"));
    }

    #[test]
    fn token_cap_stops_before_the_next_round_and_usage_is_summed() {
        let (_d, ctx) = project();
        let reg = default_registry();
        let usage = |p: u64, c: u64| json!({ "choices": [], "usage": { "prompt_tokens": p, "completion_tokens": c, "cost": 0.01 } });
        let mut t = Script {
            rounds: vec![
                vec![
                    call(0, Some("a"), Some("list_files"), "{}"),
                    usage(800, 100),
                ],
                vec![
                    call(0, Some("b"), Some("list_files"), "{}"),
                    usage(900, 100),
                ],
                vec![text("ここには来ない")],
            ],
            requests: vec![],
        };
        let mut conv = Conversation::default();
        let limits = Limits {
            max_tokens: 1_500,
            ..Default::default()
        };
        let r = run_turn(
            &mut t,
            &reg,
            &ctx,
            &Exclusion::default(),
            "m",
            &mut conv,
            "x",
            None,
            limits,
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(r.rounds, 2);
        assert!(r.stopped.unwrap().contains("トークンの上限"));
        assert_eq!(r.usage["prompt_tokens"], 1700);
        assert!((r.usage["cost"].as_f64().unwrap() - 0.02).abs() < 1e-9);
    }

    #[test]
    fn limits_are_clamped_and_missing_fields_take_defaults() {
        let l: Limits =
            serde_json::from_value(json!({ "max_rounds": 0, "max_tokens": 1 })).unwrap();
        let c = l.clamped();
        assert_eq!(c.max_rounds, 1);
        assert_eq!(c.max_tokens, 1_000);
        assert_eq!(c.max_tool_calls, 20);
    }
}
