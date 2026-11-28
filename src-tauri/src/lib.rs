//! Megane の GUI（Tauri）。解析の処理は megane-core にあり、ここは道具層への入口と画面との橋渡しだけを持つ。

use megane_core::{default_registry, Context, Registry, ToolError};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Instant;
use tauri::State;

pub mod privileged;

struct AppState {
    registry: Registry,
    ctx: Mutex<Option<Context>>,
    /// 起動時間の計測（H-08）。MEGANE_MEASURE が付いているときだけ使う
    started: Instant,
    measure: bool,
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
        ctx: Mutex::new(root.map(|root| Context { root })),
        started,
        measure: std::env::var_os("MEGANE_MEASURE").is_some(),
    };

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            project_root,
            call_tool,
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
    fn falls_back_to_cwd_then_none() {
        let c = tempfile::tempdir().unwrap();
        assert_eq!(pick_root(None, None, Some(c.path())).unwrap(), c.path());
        assert!(pick_root(None, None, None).is_none());
    }
}
