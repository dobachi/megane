import { describe, it, expect } from 'vitest';
import { locatedView, pinLocation, firstLine, pinRange, evidenceOptions } from '../core/pinview.js';

const pin = (over = {}) => ({
  id: 'p1',
  path: 'a.py',
  start_line: 3,
  end_line: 5,
  excerpt: '\n  def f():\n    pass',
  memo: '',
  origin: 'user',
  ...over,
});

describe('ピンの表示', () => {
  it('照合の結果: 移動したら移動先を開く', () => {
    expect(locatedView(pin(), { state: 'same' })).toEqual({ text: '', line: 3, warn: false });
    expect(locatedView(pin(), { state: 'moved', start_line: 9, end_line: 11 }).line).toBe(9);
    expect(locatedView(pin(), { state: 'changed' }).warn).toBe(true);
    expect(locatedView(pin(), { state: 'missing' }).text).toBe('ファイルが無い');
  });

  it('位置と抜粋の1行目', () => {
    expect(pinLocation(pin())).toBe('a.py:3-5');
    expect(pinLocation(pin({ end_line: 3 }))).toBe('a.py:3');
    expect(firstLine(pin().excerpt)).toBe('def f():');
    expect(firstLine('x'.repeat(80), 10)).toBe(`${'x'.repeat(10)}…`);
  });

  it('選択があれば選択の行、無ければ今の行', () => {
    expect(pinRange({ line: 7 }, null)).toEqual({ start: 7, end: 7 });
    expect(pinRange({ line: 7 }, { startLine: 2, endLine: 4 })).toEqual({ start: 2, end: 4 });
  });
});

describe('依頼文の根拠の候補', () => {
  it('チャットの引用と確認済みのピンは選べ、未確認のピンは選べない', () => {
    const opts = evidenceOptions({
      citations: [{ path: 'b.py', start_line: 1, end_line: 2, excerpt: 'x', source: 'chat' }],
      pins: [
        { pin: pin({ memo: '支払い' }), confirmed: true },
        { pin: pin({ id: 'p2', origin: 'ai' }), confirmed: false },
      ],
    });
    expect(opts.map((o) => o.key)).toEqual(['chat:b.py:1-2', 'pin:p1', 'pin:p2']);
    expect(opts[1].evidence).toMatchObject({
      source: 'pin',
      note: '支払い',
      excerpt: pin().excerpt,
    });
    expect(opts[1].label).toContain('支払い');
    expect(opts[2].evidence).toBeNull();
    expect(opts[2].reason).toContain('未確認');
  });

  it('材料が無くても落ちない', () => {
    expect(evidenceOptions(null)).toEqual([]);
  });
});
