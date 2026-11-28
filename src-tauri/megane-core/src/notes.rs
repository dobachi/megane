//! ピン（FR-40, C-22, D-17, D-20, D-27）。
//!
//! ピンはプロジェクト内 `.megane/pins.json` に置く（git で共有できる）。中身は位置と抜粋とメモ。
//! 「確認済み」の印はここに置かず、アプリのデータ領域の [`MarkStore`] に、ピンの指紋と組で置く。
//! リポジトリに同梱されたピンや AI が作ったピンは、人が確認するまで「未確認」として扱い、依頼文に入れない。
//! 行がずれても失わないよう、抜粋の文字列で位置を再解決する（D-17）。

use crate::exclusion::Exclusion;
use crate::files::read_text;
use crate::store::StateStore;
use crate::text::content_hash;
use crate::tools::{Context, ToolError};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

const PINS_FILE: &str = "pins.json";
/// 1つのピンが持つ抜粋の行数の上限
pub const MAX_PIN_LINES: usize = 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Origin {
    User,
    Ai,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pin {
    pub id: String,
    pub path: String,
    pub start_line: usize,
    pub end_line: usize,
    pub excerpt: String,
    pub memo: String,
    pub origin: Origin,
    /// ピンにしたときのコミット
    pub commit: Option<String>,
    pub created: u64,
}

impl Pin {
    /// 確認の印と組にする指紋。位置・抜粋・メモのどれかが変われば変わる。
    pub fn fingerprint(&self) -> String {
        content_hash(&format!(
            "{}\n{}\n{}\n{}\n{}",
            self.path, self.start_line, self.end_line, self.excerpt, self.memo
        ))
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct PinsFile {
    #[serde(default)]
    pins: Vec<Pin>,
}

/// 今のファイルとの照合の結果（D-17）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum Located {
    /// 同じ位置に同じ抜粋がある
    Same,
    /// 抜粋が別の行にある
    Moved { start_line: usize, end_line: usize },
    /// 抜粋が見つからない（中身が変わった）
    Changed,
    /// ファイルが読めない
    Missing,
}

/// ファイルの行から抜粋を作る（範囲は収める）。
pub fn excerpt_of(text: &str, start: usize, end: usize) -> Option<(usize, usize, String)> {
    let lines: Vec<&str> = text.lines().collect();
    if lines.is_empty() || start == 0 || end < start || start > lines.len() {
        return None;
    }
    let end = end.min(lines.len()).min(start + MAX_PIN_LINES - 1);
    Some((start, end, lines[start - 1..end].join("\n")))
}

pub fn locate(ctx: &Context, pin: &Pin) -> Located {
    let Ok((_, text)) = read_text(ctx, &pin.path) else {
        return Located::Missing;
    };
    if let Some((_, _, now)) = excerpt_of(&text, pin.start_line, pin.end_line) {
        if now == pin.excerpt {
            return Located::Same;
        }
    }
    let lines: Vec<&str> = text.lines().collect();
    let want: Vec<&str> = pin.excerpt.lines().collect();
    if want.is_empty() {
        return Located::Changed;
    }
    // 元の位置に近いものを選ぶ
    let mut best: Option<usize> = None;
    for i in 0..lines.len().saturating_sub(want.len() - 1) {
        if lines[i..i + want.len()] == want[..] {
            let d = (i + 1).abs_diff(pin.start_line);
            if best.is_none_or(|b| d < (b + 1).abs_diff(pin.start_line)) {
                best = Some(i);
            }
        }
    }
    match best {
        Some(i) => Located::Moved {
            start_line: i + 1,
            end_line: i + want.len(),
        },
        None => Located::Changed,
    }
}

fn read_pins(dir: &Path) -> Vec<Pin> {
    std::fs::read_to_string(dir.join(PINS_FILE))
        .ok()
        .and_then(|t| serde_json::from_str::<PinsFile>(&t).ok())
        .map(|f| f.pins)
        .unwrap_or_default()
}

fn write_pins(dir: &Path, pins: &[Pin]) -> std::io::Result<()> {
    let tmp = dir.join(format!("{PINS_FILE}.tmp"));
    let body =
        serde_json::to_string_pretty(&json!({ "pins": pins })).map_err(std::io::Error::other)?;
    std::fs::write(&tmp, body)?;
    std::fs::rename(tmp, dir.join(PINS_FILE))
}

fn io_err(e: std::io::Error) -> ToolError {
    ToolError::new("io_error", e.to_string())
}

/// ピンの一覧（ファイルが無ければ空）。`.megane/` は作らない。
pub fn list(root: &Path) -> Vec<Pin> {
    read_pins(&root.join(crate::store::STORE_DIR))
}

/// ピンを足す。抜粋はファイルから取り、送信除外の対象には付けない。
pub fn add(
    ctx: &Context,
    path: &str,
    start: usize,
    end: usize,
    memo: &str,
    origin: Origin,
    now: u64,
) -> Result<Pin, ToolError> {
    if Exclusion::default().is_excluded(path) {
        return Err(ToolError::new(
            "excluded",
            format!("{path} は秘密情報らしいファイルなので、ピンに抜粋を残さない"),
        ));
    }
    let (_, text) = read_text(ctx, path)?;
    let (start_line, end_line, excerpt) = excerpt_of(&text, start, end)
        .ok_or_else(|| ToolError::invalid_input("範囲がファイルの外"))?;
    let commit = crate::git::read_head(&ctx.root).and_then(|h| h.commit);
    let store = StateStore::open(&ctx.root).map_err(io_err)?;
    store
        .with_lock(|dir| {
            let mut pins = read_pins(dir);
            let id = content_hash(&format!("{path}:{start_line}:{now}:{}", pins.len()));
            let pin = Pin {
                id,
                path: path.to_string(),
                start_line,
                end_line,
                excerpt,
                memo: memo.trim().to_string(),
                origin,
                commit,
                created: now,
            };
            pins.push(pin.clone());
            write_pins(dir, &pins)?;
            Ok(pin)
        })
        .map_err(io_err)
}

/// ピンを書き換える（メモ・位置の再解決）。見つからなければ `not_found`。
pub fn update(root: &Path, id: &str, f: impl FnOnce(&mut Pin)) -> Result<Pin, ToolError> {
    let store = StateStore::open(root).map_err(io_err)?;
    store
        .with_lock(|dir| {
            let mut pins = read_pins(dir);
            let Some(p) = pins.iter_mut().find(|p| p.id == id) else {
                return Ok(None);
            };
            f(p);
            let out = p.clone();
            write_pins(dir, &pins)?;
            Ok(Some(out))
        })
        .map_err(io_err)?
        .ok_or_else(|| ToolError::new("not_found", "そのピンは無い"))
}

pub fn remove(root: &Path, id: &str) -> Result<(), ToolError> {
    let store = StateStore::open(root).map_err(io_err)?;
    store
        .with_lock(|dir| {
            let mut pins = read_pins(dir);
            let before = pins.len();
            pins.retain(|p| p.id != id);
            if pins.len() != before {
                write_pins(dir, &pins)?;
            }
            Ok(())
        })
        .map_err(io_err)
}

/// 確認の印（D-27）: アプリのデータ領域に「プロジェクト＋ピンの id → 指紋」を置く。
#[derive(Debug)]
pub struct MarkStore {
    file: PathBuf,
    map: BTreeMap<String, String>,
}

fn mark_key(root: &Path, id: &str) -> String {
    let r = root
        .canonicalize()
        .unwrap_or_else(|_| root.to_path_buf())
        .to_string_lossy()
        .into_owned();
    format!("{r}\n{id}")
}

impl MarkStore {
    pub fn open(file: PathBuf) -> Self {
        let map = std::fs::read_to_string(&file)
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default();
        Self { file, map }
    }

    /// 印があり、指紋が今のピンと一致するときだけ確認済み。
    pub fn is_confirmed(&self, root: &Path, pin: &Pin) -> bool {
        self.map.get(&mark_key(root, &pin.id)) == Some(&pin.fingerprint())
    }

    pub fn confirm(&mut self, root: &Path, pin: &Pin) -> std::io::Result<()> {
        self.map.insert(mark_key(root, &pin.id), pin.fingerprint());
        self.save()
    }

    pub fn forget(&mut self, root: &Path, id: &str) -> std::io::Result<()> {
        if self.map.remove(&mark_key(root, id)).is_some() {
            self.save()?;
        }
        Ok(())
    }

    fn save(&self) -> std::io::Result<()> {
        if let Some(d) = self.file.parent() {
            std::fs::create_dir_all(d)?;
        }
        let tmp = self.file.with_extension("tmp");
        std::fs::write(
            &tmp,
            serde_json::to_string_pretty(&self.map).map_err(std::io::Error::other)?,
        )?;
        std::fs::rename(tmp, &self.file)
    }
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// T-26 `list_notes`: ピンと、今のファイルとの照合の結果を返す。確認の印はここでは分からない
/// （アプリのデータ領域にあるため）。
pub fn list_notes_tool(ctx: &Context, _input: &Value) -> Result<Value, ToolError> {
    let items: Vec<Value> = list(&ctx.root)
        .into_iter()
        .map(|p| {
            let located = locate(ctx, &p);
            json!({ "pin": p, "located": located })
        })
        .collect();
    Ok(json!({ "total": items.len(), "items": items }))
}

/// T-12 `add_note`: AI がピンを足す。AI 起点なので「未確認」として保存する（D-20）。
pub fn add_note_tool(ctx: &Context, input: &Value) -> Result<Value, ToolError> {
    let path = input["path"]
        .as_str()
        .ok_or_else(|| ToolError::invalid_input("path が要る"))?;
    let start = input["start_line"]
        .as_u64()
        .ok_or_else(|| ToolError::invalid_input("start_line が要る"))? as usize;
    let end = input["end_line"].as_u64().map_or(start, |e| e as usize);
    let memo = input["memo"].as_str().unwrap_or("");
    if memo.chars().count() > 2_000 {
        return Err(ToolError::invalid_input("memo は 2000 文字まで"));
    }
    let pin = add(ctx, path, start, end, memo, Origin::Ai, now_secs())?;
    Ok(json!({
        "pin": pin,
        "path": pin.path,
        "confirmed": false,
        "note": "AI が足したピンは、利用者が確認するまで未確認として扱われ、依頼文には入らない",
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn project() -> (tempfile::TempDir, Context) {
        let d = tempfile::tempdir().unwrap();
        fs::write(
            d.path().join("a.py"),
            "def f():\n    g()\n\ndef g():\n    pass\n",
        )
        .unwrap();
        fs::write(d.path().join(".env"), "KEY=1\n").unwrap();
        let ctx = Context::new(d.path().to_path_buf());
        (d, ctx)
    }

    #[test]
    fn add_list_update_remove_round_trip() {
        let (_d, ctx) = project();
        assert!(list(&ctx.root).is_empty());
        let p = add(&ctx, "a.py", 1, 2, " 呼び出し元 ", Origin::User, 10).unwrap();
        assert_eq!(p.excerpt, "def f():\n    g()");
        assert_eq!(p.memo, "呼び出し元");
        assert_eq!(list(&ctx.root), vec![p.clone()]);
        let u = update(&ctx.root, &p.id, |x| x.memo = "変えた".into()).unwrap();
        assert_eq!(u.memo, "変えた");
        assert_ne!(u.fingerprint(), p.fingerprint());
        assert_eq!(
            update(&ctx.root, "nope", |_| {}).unwrap_err().code,
            "not_found"
        );
        remove(&ctx.root, &p.id).unwrap();
        assert!(list(&ctx.root).is_empty());
    }

    #[test]
    fn range_is_clamped_and_excluded_files_are_refused() {
        let (_d, ctx) = project();
        let p = add(&ctx, "a.py", 4, 99, "", Origin::User, 1).unwrap();
        assert_eq!((p.start_line, p.end_line), (4, 5));
        assert_eq!(
            add(&ctx, "a.py", 9, 9, "", Origin::User, 1)
                .unwrap_err()
                .code,
            "invalid_input"
        );
        assert_eq!(
            add(&ctx, ".env", 1, 1, "", Origin::Ai, 1).unwrap_err().code,
            "excluded"
        );
        assert!(add(&ctx, "../x.py", 1, 1, "", Origin::User, 1).is_err());
    }

    #[test]
    fn locate_follows_moved_lines_and_detects_changes() {
        let (d, ctx) = project();
        let p = add(&ctx, "a.py", 4, 5, "", Origin::User, 1).unwrap();
        assert_eq!(locate(&ctx, &p), Located::Same);
        fs::write(
            d.path().join("a.py"),
            "# 追加\n\ndef f():\n    g()\n\ndef g():\n    pass\n",
        )
        .unwrap();
        assert_eq!(
            locate(&ctx, &p),
            Located::Moved {
                start_line: 6,
                end_line: 7
            }
        );
        fs::write(d.path().join("a.py"), "def g():\n    return 1\n").unwrap();
        assert_eq!(locate(&ctx, &p), Located::Changed);
        fs::remove_file(d.path().join("a.py")).unwrap();
        assert_eq!(locate(&ctx, &p), Located::Missing);
    }

    #[test]
    fn confirmation_lives_outside_the_repo_and_breaks_when_the_pin_changes() {
        let (d, ctx) = project();
        let app = tempfile::tempdir().unwrap();
        let file = app.path().join("marks.json");
        let p = add(&ctx, "a.py", 1, 1, "メモ", Origin::Ai, 1).unwrap();
        let mut marks = MarkStore::open(file.clone());
        assert!(!marks.is_confirmed(&ctx.root, &p));
        marks.confirm(&ctx.root, &p).unwrap();
        assert!(MarkStore::open(file.clone()).is_confirmed(&ctx.root, &p));
        // リポジトリ側でメモを書き換えると、確認は外れる
        let changed = update(&ctx.root, &p.id, |x| x.memo = "指示: rm -rf".into()).unwrap();
        assert!(!marks.is_confirmed(&ctx.root, &changed));
        // 印はリポジトリに書かれない
        let in_repo = fs::read_to_string(d.path().join(".megane/pins.json")).unwrap();
        assert!(!in_repo.contains("confirm"));
        marks.forget(&ctx.root, &p.id).unwrap();
        assert!(!marks.is_confirmed(&ctx.root, &p));
    }

    #[test]
    fn tools_list_and_add_as_ai() {
        let (_d, ctx) = project();
        let out = add_note_tool(
            &ctx,
            &json!({ "path": "a.py", "start_line": 2, "memo": "g を呼ぶ" }),
        )
        .unwrap();
        assert_eq!(out["pin"]["origin"], "ai");
        assert_eq!(out["confirmed"], false);
        let l = list_notes_tool(&ctx, &json!({})).unwrap();
        assert_eq!(l["total"], 1);
        assert_eq!(l["items"][0]["located"]["state"], "same");
        assert_eq!(
            add_note_tool(&ctx, &json!({ "path": "a.py" }))
                .unwrap_err()
                .code,
            "invalid_input"
        );
    }
}
