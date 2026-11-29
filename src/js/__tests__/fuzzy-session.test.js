import { describe, it, expect } from 'vitest';
import { matchFiles } from '../core/fuzzy.js';
import {
  sessionKey,
  makeSession,
  loadSession,
  storeSession,
  restorablePath,
} from '../core/session.js';

const FILES = [
  'src/js/app.js',
  'src/js/core/keymap.js',
  'src/js/__tests__/keymap.test.js',
  'src-tauri/src/lib.rs',
  'tools/walk/walk.mjs',
  'docs/WALKTHROUGH.md',
  'README.md',
];

describe('matchFiles', () => {
  it('ファイル名の先頭から当たるものを上にする', () => {
    const r = matchFiles(FILES, 'keymap').map((x) => x.path);
    expect(r[0]).toBe('src/js/core/keymap.js');
    expect(r).toContain('src/js/__tests__/keymap.test.js');
    expect(r).not.toContain('src/js/app.js');
  });

  it('飛び飛びの文字でも順に現れれば当たる。大文字小文字は区別しない', () => {
    expect(matchFiles(FILES, 'kmt').map((x) => x.path)).toEqual([
      'src/js/__tests__/keymap.test.js',
    ]);
    expect(matchFiles(FILES, 'LIB')[0].path).toBe('src-tauri/src/lib.rs');
  });

  it('空白で区切ると、どの語も当たるものだけ', () => {
    expect(matchFiles(FILES, 'walk mjs').map((x) => x.path)).toEqual(['tools/walk/walk.mjs']);
    expect(matchFiles(FILES, 'walk')[0].path).toBe('tools/walk/walk.mjs');
  });

  it('空の問い合わせ・当たらないものは空。件数の上限を守る', () => {
    expect(matchFiles(FILES, '  ')).toEqual([]);
    expect(matchFiles(FILES, 'zzz')).toEqual([]);
    expect(matchFiles(FILES, 's', 2)).toHaveLength(2);
  });
});

describe('session', () => {
  const mem = () => {
    const m = new Map();
    return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v) };
  };

  it('プロジェクトごとに分けて保存し、読み戻す', () => {
    const s = mem();
    storeSession(s, '/p/a', { path: 'x.rs', line: 12, col: 3, pane: 'chat' });
    storeSession(s, '/p/b', { path: 'y.js', line: 1 });
    expect(loadSession(s, '/p/a')).toEqual({ path: 'x.rs', line: 12, col: 3, pane: 'chat' });
    expect(loadSession(s, '/p/b').path).toBe('y.js');
    expect(loadSession(s, '/p/none')).toBeNull();
    expect(sessionKey('/p/a')).toBe('megane.session:/p/a');
  });

  it('壊れた値・おかしな値はそろえる', () => {
    const s = mem();
    s.setItem(sessionKey('/r'), '{');
    expect(loadSession(s, '/r')).toBeNull();
    expect(makeSession({ path: '', line: -1, col: 1.5, pane: 'x' })).toEqual({
      path: null,
      line: 1,
      col: 1,
      pane: 'analysis',
    });
  });

  it('前回のファイルが今は無ければ開かない', () => {
    expect(restorablePath({ path: 'README.md' }, FILES)).toBe('README.md');
    expect(restorablePath({ path: 'gone.md' }, FILES)).toBeNull();
    expect(restorablePath(null, FILES)).toBeNull();
  });
});
