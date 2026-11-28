//! 根拠照合 C-23（FR-36, D-22）: AI の回答の引用が、道具が本文を返した範囲に含まれるかを判定する。
//!
//! 引用の書式は `path:開始-終了`（1行なら `path:行`）。パスはルートからの相対で、区切りは `/`。
//! 「出どころあり」は、この会話で道具が本文を返した範囲（`content_ranges`）に引用が完全に含まれること。
//! 主張が正しいことは意味しない（PR-3）。

use regex_lite::Regex;
use serde::Serialize;
use std::sync::OnceLock;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Citation {
    pub path: String,
    pub start_line: usize,
    pub end_line: usize,
    /// 回答の中の位置（バイト）
    pub at: usize,
    pub text: String,
}

/// 道具が本文を返した範囲。`hash` はそのときの内容のハッシュ（text::content_hash）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, serde::Deserialize)]
pub struct ContentRange {
    pub path: String,
    pub start_line: usize,
    pub end_line: usize,
    pub hash: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Provenance {
    /// 道具が本文を返した範囲に含まれる
    Supported,
    /// 含まれるが、その範囲の内容がその後に変わった
    SupportedButChanged,
    /// 含まれない（道具で読んでいない範囲）
    Unsupported,
}

fn pattern() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    // 拡張子つきの相対パス（英数・_・-・.・/）と行（範囲）。直前が英数や / なら URL などの一部とみなして拾わない
    RE.get_or_init(|| {
        Regex::new(r"(?:^|[^A-Za-z0-9_/.:-])((?:[A-Za-z0-9_.-]+/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\.[A-Za-z0-9]+):(\d+)(?:-(\d+))?")
            .unwrap()
    })
}

/// 回答から引用を取り出す。`..` を含むパスや絶対パス、行が逆順のものは拾わない。
pub fn extract(answer: &str) -> Vec<Citation> {
    pattern()
        .captures_iter(answer)
        .filter_map(|c| {
            let m = c.get(1)?;
            let path = m.as_str();
            if path.split('/').any(|p| p == "..") {
                return None;
            }
            let start: usize = c.get(2)?.as_str().parse().ok()?;
            let end: usize = c.get(3).map_or(Some(start), |e| e.as_str().parse().ok())?;
            if start == 0 || end < start {
                return None;
            }
            let full = c.get(0)?;
            let text_start = m.start();
            Some(Citation {
                path: path.to_string(),
                start_line: start,
                end_line: end,
                at: text_start,
                text: answer[text_start..full.end()].to_string(),
            })
        })
        .collect()
}

/// 引用の出どころを判定する。`current_hash` は、範囲の今の内容のハッシュを返す（読めなければ None）。
pub fn check(
    c: &Citation,
    ranges: &[ContentRange],
    current_hash: impl Fn(&ContentRange) -> Option<String>,
) -> Provenance {
    let covering = ranges
        .iter()
        .filter(|r| r.path == c.path && r.start_line <= c.start_line && c.end_line <= r.end_line);
    let mut any = false;
    for r in covering {
        any = true;
        if current_hash(r).as_deref() == Some(r.hash.as_str()) {
            return Provenance::Supported;
        }
    }
    if any {
        Provenance::SupportedButChanged
    } else {
        Provenance::Unsupported
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(path: &str, s: usize, e: usize, h: &str) -> ContentRange {
        ContentRange {
            path: path.into(),
            start_line: s,
            end_line: e,
            hash: h.into(),
        }
    }

    #[test]
    fn extracts_ranges_and_single_lines() {
        let a = "呼び出し元は api/checkout.py:44-52 と jobs/retry.py:31 です。";
        let cs = extract(a);
        assert_eq!(cs.len(), 2);
        assert_eq!(
            (cs[0].path.as_str(), cs[0].start_line, cs[0].end_line),
            ("api/checkout.py", 44, 52)
        );
        assert_eq!(
            (cs[1].path.as_str(), cs[1].start_line, cs[1].end_line),
            ("jobs/retry.py", 31, 31)
        );
        assert_eq!(cs[0].text, "api/checkout.py:44-52");
        assert_eq!(&a[cs[0].at..cs[0].at + cs[0].text.len()], cs[0].text);
    }

    #[test]
    fn ignores_urls_absolute_parent_and_reversed() {
        let a =
            "https://example.com/a.py:10 と /etc/passwd.txt:1 と ../x.py:3 と a.py:9-2 と a.py:0";
        assert!(extract(a).is_empty(), "{:?}", extract(a));
    }

    #[test]
    fn accepts_files_at_the_root_and_in_backticks() {
        let cs = extract("`main.rs:10-12` を見る");
        assert_eq!(cs.len(), 1);
        assert_eq!(cs[0].path, "main.rs");
    }

    #[test]
    fn supported_only_when_fully_contained_and_unchanged() {
        let ranges = vec![r("a.py", 10, 20, "h1")];
        let same = |_: &ContentRange| Some("h1".to_string());
        let changed = |_: &ContentRange| Some("h2".to_string());
        let c = |s, e| Citation {
            path: "a.py".into(),
            start_line: s,
            end_line: e,
            at: 0,
            text: String::new(),
        };
        assert_eq!(check(&c(12, 15), &ranges, same), Provenance::Supported);
        assert_eq!(check(&c(10, 20), &ranges, same), Provenance::Supported);
        assert_eq!(
            check(&c(18, 25), &ranges, same),
            Provenance::Unsupported,
            "一部だけ重なるのは出どころなし"
        );
        assert_eq!(
            check(&c(12, 15), &ranges, changed),
            Provenance::SupportedButChanged
        );
        let other = Citation {
            path: "b.py".into(),
            start_line: 12,
            end_line: 12,
            at: 0,
            text: String::new(),
        };
        assert_eq!(check(&other, &ranges, same), Provenance::Unsupported);
    }

    #[test]
    fn any_unchanged_covering_range_is_enough() {
        let ranges = vec![r("a.py", 1, 50, "old"), r("a.py", 10, 20, "new")];
        let now =
            |x: &ContentRange| Some(if x.start_line == 10 { "new" } else { "zzz" }.to_string());
        let c = Citation {
            path: "a.py".into(),
            start_line: 12,
            end_line: 13,
            at: 0,
            text: String::new(),
        };
        assert_eq!(check(&c, &ranges, now), Provenance::Supported);
    }
}
