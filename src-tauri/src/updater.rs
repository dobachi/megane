//! 自動アップデート（Tauri updater）。確かめる・入れるのは Rust 側のコマンドで行い、
//! JS には updater の権限を渡さない（D-26）。
//!
//! Linux の deb / rpm 版は、更新の適用に root が要る。updater は pkexec → zenity → 端末の sudo の順に
//! 権限を求めるが、WSL には polkit のセッションが無く、パスワードを2度聞いた末に必ず失敗する
//! （Tana で確かめた。tana/src-tauri/src/updater_env.rs）。その組み合わせでは最初から手動の更新へ案内する。

use megane_core::ToolError;
use serde::Serialize;
use tauri::utils::config::BundleType;
use tauri::utils::platform::bundle_type;
use tauri_plugin_updater::UpdaterExt;

/// 手動で更新するときの案内先。
pub const RELEASE_PAGE: &str = "https://github.com/dobachi/megane/releases/latest";

#[derive(Debug, Serialize, PartialEq)]
pub struct UpdateInfo {
    pub current: String,
    pub version: String,
    pub notes: Option<String>,
    /// アプリの中で入れて再起動まで行えるか。false なら RELEASE_PAGE へ案内する
    pub can_install: bool,
    pub release_page: &'static str,
}

/// アプリの中で入れられるか（純粋）。root が要る形式なのに認証できない環境だけが成り立たない。
pub fn can_install(needs_root: bool, no_auth: bool) -> bool {
    !(needs_root && no_auth)
}

/// WSL か（/proc/sys/kernel/osrelease に microsoft を含む）。
pub fn looks_like_wsl(osrelease: &str) -> bool {
    osrelease.to_ascii_lowercase().contains("microsoft")
}

fn is_wsl() -> bool {
    std::fs::read_to_string("/proc/sys/kernel/osrelease")
        .map(|s| looks_like_wsl(&s))
        .unwrap_or(false)
}

fn needs_root() -> bool {
    matches!(bundle_type(), Some(BundleType::Deb) | Some(BundleType::Rpm))
}

fn update_error(e: impl std::fmt::Display) -> ToolError {
    ToolError::new("update_failed", e.to_string())
}

/// 新しい版があれば、その情報を返す（無ければ null）。
#[tauri::command]
pub async fn update_check<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<Option<UpdateInfo>, ToolError> {
    let update = app
        .updater()
        .map_err(update_error)?
        .check()
        .await
        .map_err(update_error)?;
    Ok(update.map(|u| UpdateInfo {
        current: u.current_version.clone(),
        version: u.version.clone(),
        notes: u.body.clone(),
        can_install: can_install(needs_root(), is_wsl()),
        release_page: RELEASE_PAGE,
    }))
}

/// 新しい版を入れて再起動する。入れられない環境では何もせず失敗を返す（画面は手動の更新へ案内する）。
#[tauri::command]
pub async fn update_install<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<(), ToolError> {
    if !can_install(needs_root(), is_wsl()) {
        return Err(ToolError::new(
            "manual_only",
            format!("この形式・環境ではアプリの中で更新できない。{RELEASE_PAGE} から入れ直す"),
        ));
    }
    let Some(update) = app
        .updater()
        .map_err(update_error)?
        .check()
        .await
        .map_err(update_error)?
    else {
        return Ok(());
    };
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(update_error)?;
    app.restart();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_root_formats_on_unauthenticable_systems_cannot_install() {
        assert!(!can_install(true, true)); // WSL の deb / rpm 版
        assert!(can_install(true, false)); // ふつうの Linux の deb は pkexec で通る
        assert!(can_install(false, true)); // WSL でも AppImage は入れられる
        assert!(can_install(false, false));
    }

    #[test]
    fn wsl_is_detected_from_the_kernel_release() {
        assert!(looks_like_wsl("6.18.58.1-microsoft-standard-WSL2\n"));
        assert!(looks_like_wsl("4.4.0-19041-Microsoft"));
        assert!(!looks_like_wsl("6.8.0-45-generic"));
    }
}
