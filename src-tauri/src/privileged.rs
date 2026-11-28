//! 特権操作の確認（D-26, NFR-16）。
//!
//! 信頼の付与・ファイルの書き込み・外部送信は、WebView からの要求だけでは実行しない。
//! Rust 側でネイティブのダイアログを出し、利用者が承認したときだけ進める。
//! WebView でスクリプトが動いても、この確認は飛ばせない。

use tauri::{AppHandle, Runtime};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

/// 確認が必要な操作の種類。文言はここで決め、WebView から渡された文字列は本文に入れない。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Privileged {
    GrantTrust,
    WriteFile,
    SendExternal,
}

impl Privileged {
    /// ダイアログの見出しと本文。`target` はアプリ側が確かめた値（パスなど）だけを渡す。
    pub fn prompt(self, target: &str) -> (String, String) {
        match self {
            Privileged::GrantTrust => (
                "プロジェクトを信頼しますか？".into(),
                format!("{target} を信頼すると言語サーバを起動し、このリポジトリのコードが実行されることがあります。"),
            ),
            Privileged::WriteFile => (
                "ファイルに書き込みますか？".into(),
                format!("{target} に書き込みます。"),
            ),
            Privileged::SendExternal => (
                "外部に送信しますか？".into(),
                format!("{target} に、このプロジェクトの内容を送信します。"),
            ),
        }
    }
}

/// ネイティブのダイアログで確認する。承認なら true。
pub fn confirm<R: Runtime>(app: &AppHandle<R>, op: Privileged, target: &str) -> bool {
    let (title, body) = op.prompt(target);
    app.dialog()
        .message(body)
        .title(title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "進める".into(),
            "やめる".into(),
        ))
        .blocking_show()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prompts_name_the_target_and_differ_by_operation() {
        let (t1, b1) = Privileged::GrantTrust.prompt("shop-backend");
        let (t2, _) = Privileged::WriteFile.prompt("a.md");
        let (t3, b3) = Privileged::SendExternal.prompt("OpenRouter");
        assert!(b1.contains("shop-backend") && b1.contains("実行"));
        assert!(b3.contains("OpenRouter"));
        assert_ne!(t1, t2);
        assert_ne!(t2, t3);
    }
}
