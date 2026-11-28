//! 言語の判定（FR-01）。対象言語は CONCEPT §7.0。M-0 では拡張子だけで判定する。

use std::path::Path;

/// ファイルの言語。対象外なら `None`。
pub fn detect(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "py" | "pyi" => Some("python"),
        "java" => Some("java"),
        "c" | "h" => Some("c"),
        "cc" | "cpp" | "cxx" | "hh" | "hpp" | "hxx" => Some("cpp"),
        "rs" => Some("rust"),
        "js" | "mjs" | "cjs" | "jsx" => Some("javascript"),
        "ts" | "mts" | "cts" => Some("typescript"),
        "tsx" => Some("tsx"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_target_languages() {
        assert_eq!(detect(Path::new("a/b.py")), Some("python"));
        assert_eq!(detect(Path::new("A.java")), Some("java"));
        assert_eq!(detect(Path::new("x.c")), Some("c"));
        assert_eq!(detect(Path::new("x.h")), Some("c"));
        assert_eq!(detect(Path::new("x.HPP")), Some("cpp"));
        assert_eq!(detect(Path::new("main.rs")), Some("rust"));
        assert_eq!(detect(Path::new("app.js")), Some("javascript"));
        assert_eq!(detect(Path::new("a.JSX")), Some("javascript"));
        assert_eq!(detect(Path::new("a.mts")), Some("typescript"));
        assert_eq!(detect(Path::new("a.d.ts")), Some("typescript"));
        assert_eq!(detect(Path::new("App.tsx")), Some("tsx"));
        assert_eq!(detect(Path::new("data.json")), None);
    }

    #[test]
    fn other_files_have_no_language() {
        assert_eq!(detect(Path::new("README.md")), None);
        assert_eq!(detect(Path::new("Makefile")), None);
        assert_eq!(detect(Path::new(".gitignore")), None);
    }
}
