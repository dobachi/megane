//! 構文層 C-02: tree-sitter による即時の解析（D-03）。言語サーバが無くても、未信頼でも動く（FR-17, NFR-14）。

pub mod facts;
pub mod outline;
pub mod pos;

use tree_sitter::{Language, Parser, Tree};

/// 言語名（lang::detect の値）から tree-sitter の文法を返す。
pub fn grammar(lang: &str) -> Option<Language> {
    Some(match lang {
        "python" => tree_sitter_python::LANGUAGE.into(),
        "java" => tree_sitter_java::LANGUAGE.into(),
        "c" => tree_sitter_c::LANGUAGE.into(),
        "cpp" => tree_sitter_cpp::LANGUAGE.into(),
        "rust" => tree_sitter_rust::LANGUAGE.into(),
        "javascript" => tree_sitter_javascript::LANGUAGE.into(),
        "typescript" => tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into(),
        "tsx" => tree_sitter_typescript::LANGUAGE_TSX.into(),
        _ => return None,
    })
}

/// テキストを解析する。対象外の言語なら None。
pub fn parse(lang: &str, text: &str) -> Option<Tree> {
    let mut parser = Parser::new();
    parser.set_language(&grammar(lang)?).ok()?;
    parser.parse(text, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_target_language_has_a_loadable_grammar() {
        for lang in [
            "python",
            "java",
            "c",
            "cpp",
            "rust",
            "javascript",
            "typescript",
            "tsx",
        ] {
            let mut p = Parser::new();
            p.set_language(&grammar(lang).unwrap())
                .unwrap_or_else(|e| panic!("{lang}: {e}"));
        }
        assert!(grammar("markdown").is_none());
    }

    #[test]
    fn parse_produces_a_tree_without_errors_for_valid_code() {
        let tree = parse("python", "def f():\n    return 1\n").unwrap();
        assert!(!tree.root_node().has_error());
    }
}
