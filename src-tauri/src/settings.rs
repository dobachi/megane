//! アプリの設定（C-11）。いまは AI の上限（NFR-12）だけをアプリのデータ領域に置く。
//! 画面の好み（テーマ・カーソル移動など）は WebView 側の localStorage に置く。

use megane_core::agent::Limits;
use std::path::Path;

const FILE: &str = "settings.json";

#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(default)]
pub struct Settings {
    pub ai_limits: Limits,
}

/// 読む。無い・壊れているときは既定値（上限は範囲に収める）。
pub fn load(dir: &Path) -> Settings {
    let mut s: Settings = std::fs::read_to_string(dir.join(FILE))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default();
    s.ai_limits = s.ai_limits.clamped();
    s
}

pub fn save(dir: &Path, s: &Settings) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let tmp = dir.join(format!("{FILE}.tmp"));
    std::fs::write(
        &tmp,
        serde_json::to_string_pretty(s).map_err(std::io::Error::other)?,
    )?;
    std::fs::rename(tmp, dir.join(FILE))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_and_defaults() {
        let d = tempfile::tempdir().unwrap();
        assert_eq!(load(d.path()), Settings::default());
        let mut s = Settings::default();
        s.ai_limits.max_rounds = 3;
        save(d.path(), &s).unwrap();
        assert_eq!(load(d.path()).ai_limits.max_rounds, 3);
        std::fs::write(d.path().join(FILE), "{ broken").unwrap();
        assert_eq!(load(d.path()), Settings::default());
        std::fs::write(d.path().join(FILE), r#"{"ai_limits":{"max_rounds":999}}"#).unwrap();
        assert_eq!(load(d.path()).ai_limits.max_rounds, 50);
    }
}
