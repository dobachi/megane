import { describe, it, expect } from 'vitest';
import {
  loadCursor,
  storeCursor,
  parseLimit,
  LIMIT_FIELDS,
  cursorLabel,
  stepZoom,
  loadZoom,
  storeZoom,
  zoomLabel,
  ZOOM_KEY,
} from '../core/prefs.js';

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

describe('文字の大きさ', () => {
  const mem = () => {
    const m = new Map();
    return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v) };
  };

  it('一段ずつ大きく・小さくし、端では止まる', () => {
    expect(stepZoom(1, 1)).toBe(1.1);
    expect(stepZoom(1, -1)).toBe(0.9);
    expect(stepZoom(2, 1)).toBe(2);
    expect(stepZoom(0.67, -1)).toBe(0.67);
  });

  it('0 で 100% に戻す。刻みに無い値は近い刻みから動く', () => {
    expect(stepZoom(1.5, 0)).toBe(1);
    expect(stepZoom(1.12, 1)).toBe(1.25);
  });

  it('保存した値を読み、無い・壊れた値は 100%', () => {
    const s = mem();
    expect(loadZoom(s)).toBe(1);
    storeZoom(1.25, s);
    expect(loadZoom(s)).toBe(1.25);
    s.setItem(ZOOM_KEY, 'abc');
    expect(loadZoom(s)).toBe(1);
    const broken = {
      getItem: () => {
        throw new Error('x');
      },
    };
    expect(loadZoom(broken)).toBe(1);
  });

  it('百分率で表示する', () => {
    expect(zoomLabel(1.25)).toBe('125%');
    expect(zoomLabel(0.67)).toBe('67%');
  });
});
