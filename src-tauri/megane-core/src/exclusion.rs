//! 送信除外（NFR-07, DESIGN §10）: 秘密情報らしいファイルの内容を、AI に渡す前に取り除く。
//!
//! 道具の出力（JSON）を歩き、`path` が除外に当たる項目と範囲を落とす。
//! 出力の主体（トップレベルの `path`）が除外に当たるなら、結果ごと `excluded` の失敗にする。

use crate::tools::ToolError;
use serde_json::Value;

/// 既定の除外パターン（ファイル名に対する簡易グロブ。`*` は任意の文字列）。
pub const DEFAULT_PATTERNS: &[&str] = &[
    ".env",
    ".env.*",
    "*.pem",
    "*.key",
    "*.p12",
    "*.pfx",
    "*.kdbx",
    "id_rsa*",
    "id_ed25519*",
    "id_ecdsa*",
    "credentials*",
    "secrets.*",
    ".npmrc",
    ".pypirc",
    ".netrc",
    "*.keystore",
];

/// 簡易グロブの一致（`*` だけを扱う）。
fn glob(pat: &str, name: &str) -> bool {
    let parts: Vec<&str> = pat.split('*').collect();
    if parts.len() == 1 {
        return pat == name;
    }
    let mut rest = name;
    for (i, part) in parts.iter().enumerate() {
        if i == 0 {
            let Some(r) = rest.strip_prefix(part) else {
                return false;
            };
            rest = r;
        } else if i == parts.len() - 1 {
            return rest.ends_with(part);
        } else {
            let Some(pos) = rest.find(part) else {
                return false;
            };
            rest = &rest[pos + part.len()..];
        }
    }
    true
}

#[derive(Debug, Clone)]
pub struct Exclusion {
    patterns: Vec<String>,
}

impl Default for Exclusion {
    fn default() -> Self {
        Self::new(&[])
    }
}

impl Exclusion {
    /// 既定のパターンに、プロジェクトの追加分を足す。
    pub fn new(extra: &[String]) -> Self {
        let mut patterns: Vec<String> = DEFAULT_PATTERNS.iter().map(|s| s.to_string()).collect();
        patterns.extend(extra.iter().cloned());
        Self { patterns }
    }

    /// ルートからの相対パスが除外に当たるか。パターンはファイル名と、パス全体の両方に当てる。
    pub fn is_excluded(&self, rel: &str) -> bool {
        let name = rel.rsplit('/').next().unwrap_or(rel);
        self.patterns.iter().any(|p| glob(p, name) || glob(p, rel))
    }

    /// 道具の出力から除外に当たるものを落とす。落とした数を返す。
    pub fn sanitize(&self, out: &mut Value) -> Result<usize, ToolError> {
        if let Some(p) = out.get("path").and_then(Value::as_str) {
            if self.is_excluded(p) {
                return Err(ToolError::new(
                    "excluded",
                    format!("{p} は送信除外の対象なので AI には渡さない"),
                )
                .with_alternatives(&["get_outline", "search_symbols"]));
            }
        }
        Ok(self.walk(out))
    }

    fn walk(&self, v: &mut Value) -> usize {
        match v {
            Value::Array(items) => {
                let before = items.len();
                items.retain(|i| {
                    !i.get("path")
                        .and_then(Value::as_str)
                        .is_some_and(|p| self.is_excluded(p))
                });
                let mut dropped = before - items.len();
                for i in items.iter_mut() {
                    dropped += self.walk(i);
                }
                dropped
            }
            Value::Object(map) => map.values_mut().map(|x| self.walk(x)).sum(),
            _ => 0,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn default_patterns_catch_common_secrets() {
        let ex = Exclusion::default();
        for p in [
            ".env",
            "config/.env.local",
            "keys/server.pem",
            "id_rsa",
            "home/id_ed25519.pub",
            "aws/credentials",
            "app/secrets.yaml",
        ] {
            assert!(ex.is_excluded(p), "{p} は除外されるべき");
        }
        for p in [
            "src/env.py",
            "README.md",
            "src/keys.rs",
            "docs/credentials-guide.md.txt",
        ] {
            // credentials* は「credentials で始まる名前」なので credentials-guide.md.txt は当たる
            let expect = p.ends_with("credentials-guide.md.txt");
            assert_eq!(ex.is_excluded(p), expect, "{p}");
        }
    }

    #[test]
    fn extra_patterns_from_the_project() {
        let ex = Exclusion::new(&["config/prod/*".to_string()]);
        assert!(ex.is_excluded("config/prod/db.yaml"));
        assert!(!ex.is_excluded("config/dev/db.yaml"));
    }

    #[test]
    fn sanitize_drops_excluded_items_and_ranges_everywhere() {
        let ex = Exclusion::default();
        let mut out = json!({
            "items": [ { "path": "a.py", "text": "x" }, { "path": ".env", "text": "KEY=1" } ],
            "content_ranges": [ { "path": ".env", "start_line": 1 }, { "path": "a.py", "start_line": 1 } ],
            "total": 2
        });
        assert_eq!(ex.sanitize(&mut out).unwrap(), 2);
        assert_eq!(out["items"].as_array().unwrap().len(), 1);
        assert_eq!(out["content_ranges"][0]["path"], "a.py");
    }

    #[test]
    fn sanitize_rejects_a_result_about_an_excluded_file() {
        let ex = Exclusion::default();
        let mut out = json!({ "path": "deploy/.env.prod", "text": "SECRET" });
        let err = ex.sanitize(&mut out).unwrap_err();
        assert_eq!(err.code, "excluded");
    }

    #[test]
    fn glob_handles_middle_wildcards() {
        assert!(glob("a*b*c", "aXXbYYc"));
        assert!(!glob("a*b*c", "aXXcYYb"));
        assert!(glob("*", "anything"));
    }
}
