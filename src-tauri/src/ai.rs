//! アプリ内 AI（C-08）の GUI 側: OpenRouter との通信、送信の許可と記録（NFR-07）。
//! ループそのものは megane-core::agent にある。

use megane_core::agent::{SseParser, Transport};
use megane_core::ToolError;
use serde_json::{json, Value};
use std::io::BufRead;
use std::path::{Path, PathBuf};

const ENDPOINT: &str = "https://openrouter.ai/api/v1";
/// 送信記録の保持日数（D-18）
pub const LOG_RETENTION_DAYS: u64 = 30;

fn client() -> Result<reqwest::blocking::Client, ToolError> {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(180))
        .build()
        .map_err(|e| ToolError::new("http_error", e.to_string()))
}

pub struct HttpTransport {
    pub key: String,
    /// 送信記録の置き場と、送信元のプロジェクト（NFR-07）
    pub log_dir: PathBuf,
    pub project: PathBuf,
}

impl Transport for HttpTransport {
    fn stream(
        &mut self,
        request: &Value,
        on_event: &mut dyn FnMut(&Value),
    ) -> Result<(), ToolError> {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        // 送った本文を残す。記録できないなら送らない（送信の一覧を約束しているため）
        log_request(&self.log_dir, &self.project, request, now)
            .map_err(|e| ToolError::new("io_error", format!("送信記録を書けない: {e}")))?;
        let res = client()?
            .post(format!("{ENDPOINT}/chat/completions"))
            .bearer_auth(&self.key)
            .header("X-Title", "Megane")
            .header("Content-Type", "application/json")
            .body(request.to_string())
            .send()
            .map_err(|e| ToolError::new("http_error", e.to_string()).retryable())?;
        let status = res.status();
        if !status.is_success() {
            let body = res.text().unwrap_or_default();
            return Err(ToolError::new(
                "http_error",
                format!(
                    "OpenRouter が {status} を返した: {}",
                    body.chars().take(300).collect::<String>()
                ),
            ));
        }
        let mut parser = SseParser::default();
        let reader = std::io::BufReader::new(res);
        for line in reader.lines() {
            let line = line.map_err(|e| ToolError::new("http_error", e.to_string()))?;
            for ev in parser.push(&format!("{line}\n")) {
                if let Some(err) = ev.get("error") {
                    return Err(ToolError::new("provider_error", err.to_string()));
                }
                on_event(&ev);
            }
        }
        Ok(())
    }
}

/// 道具呼び出しに対応したモデルの一覧（FR-10）。
pub fn models(key: &str) -> Result<Vec<Value>, ToolError> {
    let res = client()?
        .get(format!("{ENDPOINT}/models?supported_parameters=tools"))
        .bearer_auth(key)
        .send()
        .map_err(|e| ToolError::new("http_error", e.to_string()))?;
    let v: Value = res.json_or_err()?;
    Ok(v["data"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .map(|m| json!({ "id": m["id"], "name": m["name"], "prompt": m["pricing"]["prompt"], "completion": m["pricing"]["completion"] }))
        .collect())
}

trait JsonOrErr {
    fn json_or_err(self) -> Result<Value, ToolError>;
}
impl JsonOrErr for reqwest::blocking::Response {
    fn json_or_err(self) -> Result<Value, ToolError> {
        let status = self.status();
        let text = self
            .text()
            .map_err(|e| ToolError::new("http_error", e.to_string()))?;
        if !status.is_success() {
            return Err(ToolError::new(
                "http_error",
                format!("{status}: {}", text.chars().take(300).collect::<String>()),
            ));
        }
        serde_json::from_str(&text).map_err(|e| ToolError::new("http_error", e.to_string()))
    }
}

trait Retryable {
    fn retryable(self) -> Self;
}
impl Retryable for ToolError {
    fn retryable(mut self) -> Self {
        self.retryable = true;
        self
    }
}

/// 送信記録（NFR-07, D-18）: アプリのデータ領域に日ごとの JSON Lines で、送った本文ごと残す。
pub fn log_request(
    dir: &Path,
    project: &Path,
    request: &Value,
    now_secs: u64,
) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let day = now_secs / 86_400;
    let file = dir.join(format!("{day}.jsonl"));
    let line =
        json!({ "time": now_secs, "project": project.display().to_string(), "request": request })
            .to_string();
    use std::io::Write;
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(file)?;
    writeln!(f, "{line}")
}

/// 保持日数を過ぎた送信記録を消す。消した数を返す。
pub fn prune_logs(dir: &Path, now_secs: u64) -> usize {
    let today = now_secs / 86_400;
    let Ok(rd) = std::fs::read_dir(dir) else {
        return 0;
    };
    let mut n = 0;
    for e in rd.filter_map(Result::ok) {
        let name = e.file_name().to_string_lossy().into_owned();
        let Some(day) = name
            .strip_suffix(".jsonl")
            .and_then(|d| d.parse::<u64>().ok())
        else {
            continue;
        };
        if today.saturating_sub(day) > LOG_RETENTION_DAYS && std::fs::remove_file(e.path()).is_ok()
        {
            n += 1;
        }
    }
    n
}

/// このプロジェクトの送信記録を新しい順に最大 `limit` 件読む（S-9: 送った中身を画面で確かめる）。
/// 壊れた行は飛ばす。別のプロジェクトの記録は返さない。
pub fn read_logs(dir: &Path, project: &Path, limit: usize) -> Vec<Value> {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut days: Vec<(u64, PathBuf)> = rd
        .filter_map(Result::ok)
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let day = name.strip_suffix(".jsonl")?.parse::<u64>().ok()?;
            Some((day, e.path()))
        })
        .collect();
    days.sort_by(|a, b| b.0.cmp(&a.0));
    let want = project.display().to_string();
    let mut out = Vec::new();
    for (_, path) in days {
        let Ok(text) = std::fs::read_to_string(&path) else {
            continue;
        };
        for line in text.lines().rev() {
            let Ok(v) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            if v.get("project").and_then(Value::as_str) != Some(want.as_str()) {
                continue;
            }
            out.push(v);
            if out.len() >= limit {
                return out;
            }
        }
    }
    out
}

pub fn log_dir(app_data: &Path) -> PathBuf {
    app_data.join("sendlog")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn logs_are_appended_per_day_and_pruned_after_retention() {
        let d = tempfile::tempdir().unwrap();
        let day = 86_400;
        log_request(d.path(), Path::new("/p"), &json!({"m": 1}), 100 * day).unwrap();
        log_request(d.path(), Path::new("/p"), &json!({"m": 2}), 100 * day + 5).unwrap();
        log_request(d.path(), Path::new("/p"), &json!({"m": 3}), 140 * day).unwrap();
        let first = std::fs::read_to_string(d.path().join("100.jsonl")).unwrap();
        assert_eq!(first.lines().count(), 2);
        assert!(first.contains("\"m\":1"));
        assert_eq!(prune_logs(d.path(), 140 * day), 1);
        assert!(!d.path().join("100.jsonl").exists());
        assert!(d.path().join("140.jsonl").exists());
    }

    #[test]
    fn logs_are_read_newest_first_for_this_project_only() {
        let d = tempfile::tempdir().unwrap();
        let day = 86_400;
        let (a, b) = (Path::new("/a"), Path::new("/b"));
        log_request(d.path(), a, &json!({"m": 1}), 100 * day).unwrap();
        log_request(d.path(), b, &json!({"m": 2}), 100 * day + 1).unwrap();
        log_request(d.path(), a, &json!({"m": 3}), 100 * day + 2).unwrap();
        log_request(d.path(), a, &json!({"m": 4}), 102 * day).unwrap();
        std::fs::write(d.path().join("101.jsonl"), "not json\n").unwrap();
        let got: Vec<i64> = read_logs(d.path(), a, 10)
            .iter()
            .map(|v| v["request"]["m"].as_i64().unwrap())
            .collect();
        assert_eq!(got, vec![4, 3, 1]);
        assert_eq!(read_logs(d.path(), a, 2).len(), 2);
        assert!(read_logs(&d.path().join("none"), a, 5).is_empty());
    }
}
