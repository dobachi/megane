//! 位置の規約（DESIGN §4.1）: 行と列は1始まり、列は Unicode のコードポイント単位。
//! tree-sitter のバイト位置からここで変換する。

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Pos {
    pub line: usize,
    pub col: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Range {
    pub start: Pos,
    pub end: Pos,
}

/// テキストの各行の先頭バイト位置を持ち、バイト位置を Pos に変換する。
pub struct LineIndex<'a> {
    text: &'a str,
    starts: Vec<usize>,
}

impl<'a> LineIndex<'a> {
    pub fn new(text: &'a str) -> Self {
        let mut starts = vec![0];
        starts.extend(text.match_indices('\n').map(|(i, _)| i + 1));
        Self { text, starts }
    }

    /// バイト位置を1始まりの行・列（コードポイント単位）に変換する。範囲外は末尾に丸める。
    pub fn pos(&self, byte: usize) -> Pos {
        let byte = byte.min(self.text.len());
        let line_idx = match self.starts.binary_search(&byte) {
            Ok(i) => i,
            Err(i) => i - 1,
        };
        let start = self.starts[line_idx];
        let col = self.text.get(start..byte).map_or(0, |s| s.chars().count());
        Pos {
            line: line_idx + 1,
            col: col + 1,
        }
    }

    pub fn range(&self, start_byte: usize, end_byte: usize) -> Range {
        Range {
            start: self.pos(start_byte),
            end: self.pos(end_byte),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ascii_positions_are_one_based() {
        let idx = LineIndex::new("ab\ncd\n");
        assert_eq!(idx.pos(0), Pos { line: 1, col: 1 });
        assert_eq!(idx.pos(1), Pos { line: 1, col: 2 });
        assert_eq!(idx.pos(3), Pos { line: 2, col: 1 });
        assert_eq!(idx.pos(6), Pos { line: 3, col: 1 });
    }

    #[test]
    fn columns_count_code_points_not_bytes() {
        // 「日本」は1文字3バイト。直後の x は 3 文字目
        let text = "日本x";
        let idx = LineIndex::new(text);
        assert_eq!(idx.pos(text.find('x').unwrap()), Pos { line: 1, col: 3 });
    }

    #[test]
    fn out_of_range_is_clamped() {
        let idx = LineIndex::new("a");
        assert_eq!(idx.pos(99), Pos { line: 1, col: 2 });
    }
}
