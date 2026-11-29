import { describe, it, expect } from 'vitest';
import { parseMarkdown, parseInline, markCitations, splitMarks } from '../core/markdown.js';

describe('parseMarkdown', () => {
  it('見出し・段落・区切り線', () => {
    expect(parseMarkdown('## 概要\nこれは\n続き\n\n---\n次')).toEqual([
      { type: 'heading', level: 2, text: '概要' },
      { type: 'para', text: 'これは\n続き' },
      { type: 'hr' },
      { type: 'para', text: '次' },
    ]);
  });

  it('コードブロックは中身をそのまま持つ。閉じが無くても最後まで', () => {
    expect(parseMarkdown('```rust\nfn a() {}\n# not heading\n```\nあと')).toEqual([
      { type: 'code', lang: 'rust', text: 'fn a() {}\n# not heading' },
      { type: 'para', text: 'あと' },
    ]);
    expect(parseMarkdown('```\nx')).toEqual([{ type: 'code', lang: '', text: 'x' }]);
  });

  it('箇条書き（番号つき・入れ子・続きの行）', () => {
    const b = parseMarkdown('1. 一つ目\n   続き\n2. 二つ目\n   - 子A\n   - 子B\n3. 三つ目');
    expect(b).toHaveLength(1);
    expect(b[0]).toMatchObject({ type: 'list', ordered: true, start: 1 });
    expect(b[0].items.map((x) => x.text)).toEqual(['一つ目\n続き', '二つ目', '三つ目']);
    expect(b[0].items[1].children).toEqual([
      {
        type: 'list',
        ordered: false,
        start: 1,
        items: [
          { text: '子A', children: [] },
          { text: '子B', children: [] },
        ],
      },
    ]);
  });

  it('番号の無い箇条書きと段落が続いても混ざらない', () => {
    expect(parseMarkdown('前置き\n- a\n- b\n\n後書き')).toEqual([
      { type: 'para', text: '前置き' },
      {
        type: 'list',
        ordered: false,
        start: 1,
        items: [
          { text: 'a', children: [] },
          { text: 'b', children: [] },
        ],
      },
      { type: 'para', text: '後書き' },
    ]);
  });

  it('表と引用', () => {
    expect(
      parseMarkdown('| 名前 | 役目 |\n| --- | :-: |\n| a | `x\\|y` |\n\n> 注意\n> 二行目'),
    ).toEqual([
      { type: 'table', header: ['名前', '役目'], rows: [['a', '`x|y`']] },
      { type: 'quote', blocks: [{ type: 'para', text: '注意\n二行目' }] },
    ]);
  });

  it('空や null でも落ちない', () => {
    expect(parseMarkdown('')).toEqual([]);
    expect(parseMarkdown(null)).toEqual([]);
  });
});

describe('parseInline', () => {
  it('コード・太字・斜体・リンク', () => {
    expect(parseInline('**強い** と *斜め* と `a*b` と [文書](https://x.y/z)')).toEqual([
      { type: 'strong', children: [{ type: 'text', text: '強い' }] },
      { type: 'text', text: ' と ' },
      { type: 'em', children: [{ type: 'text', text: '斜め' }] },
      { type: 'text', text: ' と ' },
      { type: 'code', text: 'a*b' },
      { type: 'text', text: ' と ' },
      { type: 'link', children: [{ type: 'text', text: '文書' }], url: 'https://x.y/z' },
    ]);
  });

  it('記号だけの * や識別子の中の _ は書式にしない', () => {
    expect(parseInline('a * b * c')).toEqual([{ type: 'text', text: 'a * b * c' }]);
    expect(parseInline('snake_case_name')).toEqual([{ type: 'text', text: 'snake_case_name' }]);
    expect(parseInline('\\*そのまま\\*')).toEqual([{ type: 'text', text: '*そのまま*' }]);
  });

  it('閉じの無い記号は文字のまま', () => {
    expect(parseInline('`閉じない')).toEqual([{ type: 'text', text: '`閉じない' }]);
    expect(parseInline('**閉じない')).toEqual([{ type: 'text', text: '**閉じない' }]);
  });

  it('HTML のような文字も、ただの文字として持つ', () => {
    expect(parseInline('<img src=x onerror=alert(1)>')).toEqual([
      { type: 'text', text: '<img src=x onerror=alert(1)>' },
    ]);
  });
});

describe('引用の目印', () => {
  it('引用を目印に置き換え、書式の中でも番号に戻せる', () => {
    const c1 = { text: 'a.rs:1' };
    const c2 = { text: 'b.rs:2' };
    const { text, cites } = markCitations([
      { kind: 'text', text: '見る `' },
      { kind: 'cite', citation: c1 },
      { kind: 'text', text: '` と **' },
      { kind: 'cite', citation: c2 },
      { kind: 'text', text: '**' },
    ]);
    expect(cites).toEqual([c1, c2]);
    const inl = parseInline(text);
    expect(inl[1].type).toBe('code');
    expect(splitMarks(inl[1].text)).toEqual([0]);
    expect(splitMarks(inl[3].children[0].text)).toEqual([1]);
    expect(splitMarks('前後')).toEqual(['前', 0, '後']);
  });
});
