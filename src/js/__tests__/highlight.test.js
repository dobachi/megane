import { describe, it, expect } from 'vitest';
import { highlightTree } from '@lezer/highlight';
import { parser as python } from '@lezer/python';
import { parser as rust } from '@lezer/rust';
import { megaHighlighter } from '../core/highlight.js';

/** 文字列のどの部分にどのクラスが付くかを集める。 */
function classesOf(parser, code) {
  const out = {};
  highlightTree(parser.parse(code), megaHighlighter, (from, to, cls) => {
    const text = code.slice(from, to);
    (out[text] ??= new Set()).add(cls);
  });
  return out;
}

describe('構文強調の分類', () => {
  it('Python: 定義・呼び出し・文字列・コメント・デコレータ', () => {
    const c = classesOf(
      python,
      '@cache\ndef charge(self, order):\n    # 合計\n    total = sum(order)\n    self.pay("x", 1)\n',
    );
    expect(c.def).toContain('tok-keyword');
    expect(c.charge).toContain('tok-def');
    expect(c.sum).toContain('tok-function');
    expect(c.pay).toContain('tok-function');
    expect(c['"x"']).toContain('tok-string');
    expect(c['1']).toContain('tok-number');
    expect(c['# 合計']).toContain('tok-comment');
    expect(c['@']).toContain('tok-meta');
  });

  it('Rust: マクロ・型・名前空間・呼び出し', () => {
    const c = classesOf(
      rust,
      'fn main() { let v: Vec<u8> = std::fs::read(p).unwrap(); println!("{}", v.len()); self.x }',
    );
    expect(c.main).toContain('tok-def');
    expect(c.Vec).toContain('tok-type');
    expect(c['println!'] ?? c.println).toBeTruthy();
    expect([...(c['println!'] ?? c.println)].join(' ')).toContain('tok-macro');
    expect(c.std).toContain('tok-namespace');
    expect(c.unwrap).toContain('tok-function');
    expect(c.self).toContain('tok-self');
  });
});
