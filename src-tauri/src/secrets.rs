//! API キーの保管（NFR-06, C-11）。OS の鍵ストアを使い、無い環境（WSL など）ではファイルに退避する。
//!
//! 退避先は `~/.config/megane/openrouter_key`（権限 600）。H-17 の試作スクリプトと同じ場所。
//! キーはフロントエンドに返さない（D-06）。画面には「ある／ない」と保管場所だけを出す。

use std::path::PathBuf;

const SERVICE: &str = "megane";
const USER: &str = "openrouter";

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Storage {
    Keyring,
    File,
}

pub fn fallback_file() -> Option<PathBuf> {
    dirs_home().map(|h| h.join(".config").join("megane").join("openrouter_key"))
}

fn dirs_home() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

/// 環境変数 → 鍵ストア → 退避ファイルの順に探す。
pub fn get_key() -> Option<(String, Storage)> {
    if let Ok(k) = std::env::var("OPENROUTER_API_KEY") {
        if !k.trim().is_empty() {
            return Some((k.trim().to_string(), Storage::File));
        }
    }
    if let Ok(entry) = keyring::Entry::new(SERVICE, USER) {
        if let Ok(k) = entry.get_password() {
            return Some((k, Storage::Keyring));
        }
    }
    let k = std::fs::read_to_string(fallback_file()?).ok()?;
    let k = k.trim().to_string();
    (!k.is_empty()).then_some((k, Storage::File))
}

/// 保存する。鍵ストアに入れられなければ退避ファイルに書く。どこに入れたかを返す。
pub fn set_key(key: &str) -> std::io::Result<Storage> {
    let key = key.trim();
    if let Ok(entry) = keyring::Entry::new(SERVICE, USER) {
        if entry.set_password(key).is_ok() && entry.get_password().ok().as_deref() == Some(key) {
            return Ok(Storage::Keyring);
        }
    }
    let file =
        fallback_file().ok_or_else(|| std::io::Error::other("ホームディレクトリが分からない"))?;
    write_private(&file, key)?;
    Ok(Storage::File)
}

/// 本人だけが読めるファイルとして書く。
pub fn write_private(file: &std::path::Path, text: &str) -> std::io::Result<()> {
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
        }
    }
    std::fs::write(file, text)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(file, std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn private_file_is_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("sub/key");
        write_private(&f, "sk-test").unwrap();
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "sk-test");
        assert_eq!(
            std::fs::metadata(&f).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
}
