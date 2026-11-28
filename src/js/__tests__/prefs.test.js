import { describe, it, expect } from 'vitest';
import { loadCursor, storeCursor, parseLimit, LIMIT_FIELDS, cursorLabel } from '../core/prefs.js';

function memory() {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
}

describe('カーソル移動の設定', () => {
  it('既定は標準。保存した値を読み、知らない値は標準', () => {
    const s = memory();
    expect(loadCursor(s)).toBe('standard');
    storeCursor('vim', s);
    expect(loadCursor(s)).toBe('vim');
    storeCursor('emacs', s);
    expect(loadCursor(s)).toBe('standard');
    expect(cursorLabel('vim')).toBe('Vim 風');
  });

  it('localStorage が使えなくても落ちない', () => {
    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    expect(loadCursor(broken)).toBe('standard');
    expect(() => storeCursor('vim', broken)).not.toThrow();
  });
});

describe('AI の上限の欄', () => {
  const rounds = LIMIT_FIELDS.find((f) => f.key === 'max_rounds');
  it('数字だけを受け、範囲に収める', () => {
    expect(parseLimit('5', rounds)).toBe(5);
    expect(parseLimit(' 99 ', rounds)).toBe(50);
    expect(parseLimit('0', rounds)).toBe(1);
    expect(parseLimit('', rounds)).toBeNull();
    expect(parseLimit('1e3', rounds)).toBeNull();
    expect(parseLimit('-3', rounds)).toBeNull();
  });
});
