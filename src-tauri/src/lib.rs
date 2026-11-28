//! Megane の GUI（Tauri）。解析の処理は megane-core にあり、ここは道具層への入口と画面との橋渡しだけを持つ。

use megane_core::agent::{Conversation, EditorContext, Limits, UiEvent};
use megane_core::trust::TrustStore;
use megane_core::{default_registry, Context, Registry, ToolError};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Instant;
use tauri::{Emitter, Manager, State};

pub mod ai;
pub mod privileged;
pub mod secrets;
pub mod settings;

struct AppState {
    registry: Registry,
    ctx: Mutex<Option<Context>>,
    /// 起動時間の計測（H-08）。MEGANE_MEASURE が付いているときだけ使う
    started: Instant,
    measure: bool,
    /// このセッションでエディタに開いたファイル。保存はここに載ったものだけ許す
    opened: Mutex<std::collections::BTreeSet<String>>,
    /// 保存を一度承認したファイル（このセッションの間だけ）
    approved: Mutex<std::collections::BTreeSet<String>>,
    /// 信頼の保存先（アプリのデータ領域。D-27）。起動時に setup で開く
    trust: Mutex<Option<TrustStore>>,
    /// 外部送信の許可（プロジェクトごと。NFR-07）。保存の仕組みは信頼と同じ
    consent: Mutex<Option<TrustStore>>,
    /// アプリのデータ領域
    app_data: Mutex<Option<PathBuf>>,
    /// アプリ内 AI との会話（1つ。送信中はロックで排他する）
    conv: Mutex<Conversation>,
}

/// 保存の可否（純粋な判定。D-26）。
#[derive(Debug, PartialEq, Eq)]
pub enum SaveDecision {
    /// このセッションで開いていないファイルには書かない
    Reject,
    /// 最初の保存なので、ネイティブのダイアログで確認する
    Confirm,
    /// 承認済み
    Allow,
}

pub fn save_decision(
    opened: &std::collections::BTreeSet<String>,
    approved: &std::collections::BTreeSet<String>,
    path: &str,
) -> SaveDecision {
    if !opened.contains(path) {
        SaveDecision::Reject
    } else if approved.contains(path) {
        SaveDecision::Allow
    } else {
        SaveDecision::Confirm
    }
}

/// 開くプロジェクトのルートを決める純粋関数。
/// 優先順: コマンドライン引数 → 環境変数 MEGANE_ROOT → カレントディレクトリ。
/// ディレクトリでないものは採らない。
pub fn pick_root(arg: Option<&str>, env: Option<&str>, cwd: Option<&Path>) -> Option<PathBuf> {
    let candidates = [
        arg.map(PathBuf::from),
        env.map(PathBuf::from),
        cwd.map(Path::to_path_buf),
    ];
    candidates.into_iter().flatten().find(|p| p.is_dir())
}

/// プロジェクトの情報（ルート・git の HEAD・信頼）。画面のヘッダーに出す。
#[tauri::command]
fn project_info(state: State<'_, AppState>) -> Value {
    let root = state
        .ctx
        .lock()
        .ok()
        .and_then(|c| c.as_ref().map(|c| c.root.clone()));
    let Some(root) = root else {
        return serde_json::json!({ "root": null });
    };
    let trusted = state
        .trust
        .lock()
        .ok()
        .and_then(|t| t.as_ref().map(|t| t.is_trusted(&root)))
        .unwrap_or(false);
    serde_json::json!({
        "root": root.display().to_string(),
        "git": megane_core::git::read_head(&root),
        "trusted": trusted,
    })
}

/// プロジェクトに信頼を与える。ネイティブのダイアログで確認し、アプリのデータ領域に保存する（NFR-14, D-27）。
#[tauri::command]
fn grant_trust<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: State<'_, AppState>,
) -> Result<bool, ToolError> {
    let root = state
        .ctx
        .lock()
        .ok()
        .and_then(|c| c.as_ref().map(|c| c.root.clone()))
        .ok_or_else(|| ToolError::new("no_project", "プロジェクトが開かれていない"))?;
    let name = root
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    if !privileged::confirm(&app, privileged::Privileged::GrantTrust, &name) {
        return Ok(false);
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mut guard = state
        .trust
        .lock()
        .map_err(|_| ToolError::new("internal", "状態の取得に失敗した"))?;
    let store = guard
        .as_mut()
        .ok_or_else(|| ToolError::new("internal", "信頼の保存先が無い"))?;
    store
        .grant(&root, now)
        .map_err(|e| ToolError::new("io_error", e.to_string()))?;
    Ok(true)
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn current_root(state: &AppState) -> Result<PathBuf, ToolError> {
    state
        .ctx
        .lock()
        .ok()
        .and_then(|c| c.as_ref().map(|c| c.root.clone()))
        .ok_or_else(|| ToolError::new("no_project", "プロジェクトが開かれていない"))
}

/// AI の状態: キーの有無と保管場所、このプロジェクトでの送信の許可。キー自体は返さない（D-06）。
#[tauri::command]
fn ai_status(state: State<'_, AppState>) -> Value {
    let key = secrets::get_key();
    let consented = current_root(&state)
        .ok()
        .and_then(|root| {
            state
                .consent
                .lock()
                .ok()
                .and_then(|c| c.as_ref().map(|c| c.is_trusted(&root)))
        })
        .unwrap_or(false);
    serde_json::json!({
        "has_key": key.is_some(),
        "storage": key.map(|(_, s)| s),
        "consented": consented,
    })
}

#[tauri::command]
fn ai_set_key(key: String) -> Result<secrets::Storage, ToolError> {
    if key.trim().is_empty() {
        return Err(ToolError::invalid_input("キーが空"));
    }
    secrets::set_key(&key).map_err(|e| ToolError::new("io_error", e.to_string()))
}

#[tauri::command]
async fn ai_models() -> Result<Vec<Value>, ToolError> {
    let (key, _) = secrets::get_key().ok_or_else(|| ToolError::new("no_key", "API キーが無い"))?;
    tauri::async_runtime::spawn_blocking(move || ai::models(&key))
        .await
        .map_err(|e| ToolError::new("internal", e.to_string()))?
}

fn app_data(state: &AppState) -> Result<PathBuf, ToolError> {
    state
        .app_data
        .lock()
        .ok()
        .and_then(|d| d.clone())
        .ok_or_else(|| ToolError::new("internal", "アプリのデータ領域が無い"))
}

#[tauri::command]
fn ai_limits_get(state: State<'_, AppState>) -> Result<Limits, ToolError> {
    Ok(settings::load(&app_data(&state)?).ai_limits)
}

#[tauri::command]
fn ai_limits_set(state: State<'_, AppState>, limits: Limits) -> Result<Limits, ToolError> {
    let dir = app_data(&state)?;
    let mut s = settings::load(&dir);
    s.ai_limits = limits.clamped();
    settings::save(&dir, &s).map_err(|e| ToolError::new("io_error", e.to_string()))?;
    Ok(s.ai_limits)
}

#[tauri::command]
fn ai_reset(state: State<'_, AppState>) -> Result<(), ToolError> {
    let mut conv = state
        .conv
        .try_lock()
        .map_err(|_| ToolError::new("busy", "応答の途中"))?;
    *conv = Conversation::default();
    Ok(())
}

/// AI に送る。最初の送信はプロジェクトごとにネイティブで確認する。応答はイベントで流す
/// （ai-event: 本文の断片と道具の実行、ai-done: 結果、ai-error: 失敗）。
#[tauri::command]
fn ai_send<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: State<'_, AppState>,
    text: String,
    model: String,
    editor: Option<EditorContext>,
) -> Result<(), ToolError> {
    let (key, _) = secrets::get_key().ok_or_else(|| ToolError::new("no_key", "API キーが無い"))?;
    let root = current_root(&state)?;
    let consented = state
        .consent
        .lock()
        .ok()
        .and_then(|c| c.as_ref().map(|c| c.is_trusted(&root)))
        .unwrap_or(false);
    if !consented {
        if !privileged::confirm(&app, privileged::Privileged::SendExternal, "OpenRouter") {
            return Err(ToolError::new("cancelled", "送信をやめた"));
        }
        if let Ok(mut c) = state.consent.lock() {
            if let Some(c) = c.as_mut() {
                let _ = c.grant(&root, now_secs());
            }
        }
    }
    let data = app_data(&state)?;
    let log_dir = ai::log_dir(&data);
    let limits = settings::load(&data).ai_limits;
    std::thread::spawn(move || {
        let state = app.state::<AppState>();
        let Ok(mut conv) = state.conv.try_lock() else {
            let _ = app.emit("ai-error", ToolError::new("busy", "前の応答の途中"));
            return;
        };
        let ctx = match state.ctx.lock().ok().and_then(|c| c.clone()) {
            Some(c) => c,
            None => return,
        };
        let mut transport = ai::HttpTransport {
            key,
            log_dir,
            project: root,
        };
        let ex = megane_core::exclusion::Exclusion::default();
        let result = megane_core::agent::run_turn(
            &mut transport,
            &state.registry,
            &ctx,
            &ex,
            &model,
            &mut conv,
            &text,
            editor.as_ref(),
            limits,
            &mut |ev: UiEvent| {
                let _ = app.emit("ai-event", &ev);
            },
        );
        match result {
            Ok(r) => {
                let _ = app.emit("ai-done", &r);
            }
            Err(e) => {
                let _ = app.emit("ai-error", &e);
            }
        }
    });
    Ok(())
}

/// 開いているプロジェクトのルート（表示用）。
#[tauri::command]
fn project_root(state: State<'_, AppState>) -> Option<String> {
    let ctx = state.ctx.lock().ok()?;
    ctx.as_ref().map(|c| c.root.display().to_string())
}

/// 道具層 C-04 の唯一の入口。UI のボタンもアプリ内 AI も、ここを通って道具を呼ぶ。
#[tauri::command]
fn call_tool(state: State<'_, AppState>, name: String, input: Value) -> Result<Value, ToolError> {
    let guard = state
        .ctx
        .lock()
        .map_err(|_| ToolError::new("internal", "状態の取得に失敗した"))?;
    let ctx = guard
        .as_ref()
        .ok_or_else(|| ToolError::new("no_project", "プロジェクトが開かれていない"))?;
    state.registry.call(ctx, &name, &input)
}

/// エディタで開くために、ファイルの全文と言語を返す（FR-02）。
#[tauri::command]
fn open_file(state: State<'_, AppState>, path: String) -> Result<Value, ToolError> {
    let guard = state
        .ctx
        .lock()
        .map_err(|_| ToolError::new("internal", "状態の取得に失敗した"))?;
    let ctx = guard
        .as_ref()
        .ok_or_else(|| ToolError::new("no_project", "プロジェクトが開かれていない"))?;
    let (_, text) = megane_core::files::read_text(ctx, &path)?;
    if let Ok(mut opened) = state.opened.lock() {
        opened.insert(path.clone());
    }
    Ok(serde_json::json!({
        "path": path,
        "lang": megane_core::lang::detect(Path::new(&path)),
        "text": text,
    }))
}

/// エディタの内容を保存する。開いたファイルにだけ書き、最初の保存はネイティブのダイアログで確認する（D-26）。
#[tauri::command]
fn save_file<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: State<'_, AppState>,
    path: String,
    text: String,
) -> Result<(), ToolError> {
    let decision = {
        let opened = state
            .opened
            .lock()
            .map_err(|_| ToolError::new("internal", "状態の取得に失敗した"))?;
        let approved = state
            .approved
            .lock()
            .map_err(|_| ToolError::new("internal", "状態の取得に失敗した"))?;
        save_decision(&opened, &approved, &path)
    };
    match decision {
        SaveDecision::Reject => {
            return Err(ToolError::new(
                "not_opened",
                format!("{path} はこのセッションで開いていない"),
            ))
        }
        SaveDecision::Confirm => {
            if !privileged::confirm(&app, privileged::Privileged::WriteFile, &path) {
                return Err(ToolError::new("cancelled", "保存をやめた"));
            }
            if let Ok(mut approved) = state.approved.lock() {
                approved.insert(path.clone());
            }
        }
        SaveDecision::Allow => {}
    }
    let guard = state
        .ctx
        .lock()
        .map_err(|_| ToolError::new("internal", "状態の取得に失敗した"))?;
    let ctx = guard
        .as_ref()
        .ok_or_else(|| ToolError::new("no_project", "プロジェクトが開かれていない"))?;
    megane_core::files::write_text_atomic(ctx, &path, &text)
}

/// 実機確認用: 起動時に開く位置と右パネル（MEGANE_OPEN=path:行、MEGANE_PANEL=incoming など）。
#[tauri::command]
fn startup_hint() -> Value {
    serde_json::json!({
        "open": std::env::var("MEGANE_OPEN").ok(),
        "panel": std::env::var("MEGANE_PANEL").ok(),
    })
}

/// 画面が最初の一覧を描き終えたことを受け取る。計測時だけ経過時間を標準エラーに出す（H-08, NFR-01）。
#[tauri::command]
fn mark_ready(state: State<'_, AppState>) {
    if state.measure {
        eprintln!("megane-ready-ms {}", state.started.elapsed().as_millis());
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let started = Instant::now();
    let arg = std::env::args().nth(1);
    let env = std::env::var("MEGANE_ROOT").ok();
    let cwd = std::env::current_dir().ok();
    let root = pick_root(arg.as_deref(), env.as_deref(), cwd.as_deref());
    let state = AppState {
        registry: default_registry(),
        ctx: Mutex::new(root.map(Context::new)),
        started,
        measure: std::env::var_os("MEGANE_MEASURE").is_some(),
        opened: Mutex::new(Default::default()),
        approved: Mutex::new(Default::default()),
        trust: Mutex::new(None),
        consent: Mutex::new(None),
        app_data: Mutex::new(None),
        conv: Mutex::new(Conversation::default()),
    };

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(state)
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            let st = app.state::<AppState>();
            if let Ok(mut t) = st.trust.lock() {
                *t = Some(TrustStore::open(dir.join("trust.json")));
            }
            if let Ok(mut c) = st.consent.lock() {
                *c = Some(TrustStore::open(dir.join("send_consent.json")));
            }
            ai::prune_logs(&ai::log_dir(&dir), now_secs());
            if let Ok(mut d) = st.app_data.lock() {
                *d = Some(dir);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            project_root,
            project_info,
            grant_trust,
            ai_status,
            ai_set_key,
            ai_models,
            ai_reset,
            ai_limits_get,
            ai_limits_set,
            ai_send,
            call_tool,
            open_file,
            save_file,
            startup_hint,
            mark_ready
        ])
        .run(tauri::generate_context!())
        .expect("Megane の起動に失敗した");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arg_wins_over_env_and_cwd() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let got = pick_root(a.path().to_str(), b.path().to_str(), Some(b.path()));
        assert_eq!(got.unwrap(), a.path());
    }

    #[test]
    fn non_directory_candidates_are_skipped() {
        let b = tempfile::tempdir().unwrap();
        let got = pick_root(Some("/no/such/dir/megane"), b.path().to_str(), None);
        assert_eq!(got.unwrap(), b.path());
    }

    #[test]
    fn save_requires_opened_and_confirms_once() {
        let mut opened = std::collections::BTreeSet::new();
        let mut approved = std::collections::BTreeSet::new();
        assert_eq!(
            save_decision(&opened, &approved, "a.py"),
            SaveDecision::Reject
        );
        opened.insert("a.py".to_string());
        assert_eq!(
            save_decision(&opened, &approved, "a.py"),
            SaveDecision::Confirm
        );
        approved.insert("a.py".to_string());
        assert_eq!(
            save_decision(&opened, &approved, "a.py"),
            SaveDecision::Allow
        );
        assert_eq!(
            save_decision(&opened, &approved, "b.py"),
            SaveDecision::Reject
        );
    }

    #[test]
    fn falls_back_to_cwd_then_none() {
        let c = tempfile::tempdir().unwrap();
        assert_eq!(pick_root(None, None, Some(c.path())).unwrap(), c.path());
        assert!(pick_root(None, None, None).is_none());
    }
}
