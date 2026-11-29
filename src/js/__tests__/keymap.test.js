import { describe, it, expect } from 'vitest';
import {
  normalizeKey,
  resolveKey,
  keyGuide,
  helpSections,
  modeFor,
  isModifierOnly,
} from '../core/keymap.js';

const read = { mode: 'read', pending: null };
const edit = { mode: 'edit', pending: null };

describe('normalizeKey', () => {
  it('1文字のキーは Shift を含めず文字そのもの', () => {
    expect(normalizeKey({ key: 'g' })).toBe('g');
    expect(normalizeKey({ key: '?', shiftKey: true })).toBe('?');
  });
  it('修飾つきは小文字でまとめ、Meta は Ctrl として扱う', () => {
    expect(normalizeKey({ key: 'T', ctrlKey: true })).toBe('Ctrl+t');
    expect(normalizeKey({ key: 's', metaKey: true })).toBe('Ctrl+s');
    expect(normalizeKey({ key: 'F', ctrlKey: true, shiftKey: true })).toBe('Ctrl+Shift+f');
    expect(normalizeKey({ key: 'ArrowLeft', altKey: true })).toBe('Alt+ArrowLeft');
    expect(normalizeKey({ key: 'Escape' })).toBe('Escape');
  });
});

describe('resolveKey', () => {
  it('二打鍵: リーダーで待ち、続きで動作が決まる', () => {
    const first = resolveKey('g', read);
    expect(first).toEqual({ pending: 'g', consumed: true });
    expect(resolveKey('d', { mode: 'read', pending: 'g' })).toEqual({
      action: 'goto:definition',
      pending: null,
      consumed: true,
    });
  });

  it('二打鍵の途中で知らないキーは取り消して食べる', () => {
    expect(resolveKey('z', { mode: 'read', pending: 'g' })).toEqual({
      pending: null,
      consumed: true,
    });
  });

  it('閲覧モードの1打のキー', () => {
    expect(resolveKey('e', read).action).toBe('mode:edit');
    expect(resolveKey('?', read).action).toBe('help:open');
    expect(resolveKey('x', read)).toEqual({ pending: null, consumed: false });
  });

  it('編集モードでは1文字のキーも二打鍵も効かず、入力に回す', () => {
    expect(resolveKey('g', edit)).toEqual({ pending: null, consumed: false });
    expect(resolveKey('e', edit).consumed).toBe(false);
  });

  it('修飾つきのキーは両モードで効く。保存と Esc は編集モードだけ', () => {
    expect(resolveKey('Ctrl+t', read).action).toBe('symbol:search');
    expect(resolveKey('Ctrl+t', edit).action).toBe('symbol:search');
    expect(resolveKey('Ctrl+s', edit).action).toBe('file:save');
    expect(resolveKey('Ctrl+s', read).consumed).toBe(false);
    expect(resolveKey('Escape', edit).action).toBe('mode:read');
  });
});

describe('keyGuide', () => {
  it('閲覧モードでは主なキーと二打鍵の入口を出す', () => {
    const g = keyGuide(read);
    expect(g.title).toBeNull();
    expect(g.items.map((i) => i.key)).toContain('g d');
    expect(g.items.map((i) => i.key)).toContain('?');
  });
  it('二打鍵の途中は続きの一覧と取り消し', () => {
    const g = keyGuide({ mode: 'read', pending: 'v' });
    expect(g.title).toBe('v 表示…');
    expect(g.items).toContainEqual({ key: 't', label: 'テーマ切替' });
    expect(g.items.at(-1)).toEqual({ key: 'Esc', label: '取り消し' });
  });
  it('編集モードの案内', () => {
    expect(keyGuide(edit).title).toBe('編集モード');
  });
});

describe('helpSections', () => {
  it('すべての割り当てを、ガイドと同じ定義から出す', () => {
    const all = helpSections().flatMap((s) => s.items.map((i) => i.key));
    expect(all).toContain('g d');
    expect(all).toContain('Ctrl+t');
    expect(all).toContain('v k');
    // ガイドに出るキーはヘルプにも必ずある（表示と定義がずれない）
    const norm = (k) =>
      k.replace('Ctrl+T', 'Ctrl+t').replace('Ctrl+P', 'Ctrl+p').replace('Alt+←', 'Alt+ArrowLeft');
    for (const item of keyGuide(read).items.filter((i) => !['v', 'y'].includes(i.key))) {
      expect(all).toContain(norm(item.key));
    }
  });
});

describe('modeFor（入力欄ではモードのキーを効かせない）', () => {
  const input = { tagName: 'TEXTAREA', closest: () => null };
  const cm = {
    tagName: 'DIV',
    isContentEditable: true,
    closest: (s) => (s === '.cm-editor' ? {} : null),
  };

  it('チャットの入力欄では a や g を食べない', () => {
    expect(modeFor(input, 'read')).toBe('input');
    expect(resolveKey('a', { mode: modeFor(input, 'read'), pending: null }).consumed).toBe(false);
    expect(resolveKey('g', { mode: modeFor(input, 'read'), pending: null }).consumed).toBe(false);
  });

  it('入力欄でも Ctrl+T などは効き、編集専用の Ctrl+S は効かない', () => {
    expect(resolveKey('Ctrl+t', { mode: 'input', pending: null }).action).toBe('symbol:search');
    expect(resolveKey('Ctrl+s', { mode: 'input', pending: null }).consumed).toBe(false);
  });

  it('エディタの中は今のモードのまま', () => {
    expect(modeFor(cm, 'read')).toBe('read');
    expect(modeFor(cm, 'edit')).toBe('edit');
    expect(modeFor(null, 'read')).toBe('read');
  });

  it('閲覧モードの a は AI と相談', () => {
    expect(resolveKey('a', { mode: 'read', pending: null }).action).toBe('ai:chat');
  });
});

describe('Vim 風のカーソル移動', () => {
  const vimRead = { mode: 'read', pending: null, cursor: 'vim' };

  it('設定が Vim 風のときだけ hjkl などが効く', () => {
    expect(resolveKey('j', vimRead).action).toBe('move:down');
    expect(resolveKey('$', vimRead).action).toBe('move:lineEnd');
    expect(resolveKey('G', vimRead).action).toBe('move:bottom');
    expect(resolveKey('i', vimRead).action).toBe('mode:edit');
    expect(resolveKey('j', read)).toEqual({ pending: null, consumed: false });
  });

  it('既存のキー（e・二打鍵）は Vim 風でも同じ', () => {
    expect(resolveKey('e', vimRead).action).toBe('mode:edit');
    expect(resolveKey('g', vimRead)).toEqual({ pending: 'g', consumed: true });
    expect(resolveKey('d', { ...vimRead, pending: 'g' }).action).toBe('goto:definition');
    expect(resolveKey('g', { ...vimRead, pending: 'g' }).action).toBe('move:top');
    expect(resolveKey('g', { mode: 'read', pending: 'g' }).consumed).toBe(true);
    expect(resolveKey('g', { mode: 'read', pending: 'g' }).action).toBeUndefined();
  });

  it('Ctrl+D / Ctrl+U は Vim 風の閲覧モードだけ', () => {
    expect(resolveKey('Ctrl+d', vimRead).action).toBe('move:halfDown');
    expect(resolveKey('Ctrl+d', read).consumed).toBe(false);
    expect(resolveKey('Ctrl+d', { ...vimRead, mode: 'edit' }).consumed).toBe(false);
  });

  it('編集モードと入力欄では効かない', () => {
    expect(resolveKey('j', { ...vimRead, mode: 'edit' }).consumed).toBe(false);
    expect(resolveKey('j', { ...vimRead, mode: 'input' }).consumed).toBe(false);
  });

  it('キーガイドとヘルプに出る', () => {
    expect(keyGuide({ ...vimRead }).items[0].label).toBe('移動');
    expect(keyGuide({ ...vimRead, pending: 'g' }).items.some((i) => i.key === 'g')).toBe(true);
    expect(keyGuide(read).items.some((i) => i.label === '移動')).toBe(false);
    const all = helpSections().flatMap((s) => s.items.map((i) => i.key));
    expect(all).toContain('Ctrl+d');
    expect(all).toContain('g g');
  });
});

describe('isModifierOnly', () => {
  it('修飾キーだけの keydown を見分ける（12G の Shift で回数を消さないため）', () => {
    for (const key of ['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock'])
      expect(isModifierOnly({ key })).toBe(true);
  });
  it('文字や名前つきのキーは修飾キーではない', () => {
    for (const key of ['G', 'g', '?', '1', 'Escape', 'Enter', 'ArrowLeft', 'F1'])
      expect(isModifierOnly({ key })).toBe(false);
  });
});

describe('文字の大きさのキー', () => {
  const at = (ev, mode = 'read') =>
    resolveKey(normalizeKey(ev), { mode, pending: null, cursor: 'standard' }).action;

  it('配列の違いを吸収して、どのモードでも効く', () => {
    expect(at({ key: '=', ctrlKey: true })).toBe('zoom:in'); // US
    expect(at({ key: '+', ctrlKey: true, shiftKey: true })).toBe('zoom:in'); // 日本語配列
    expect(at({ key: '+', ctrlKey: true })).toBe('zoom:in'); // テンキー
    expect(at({ key: '-', ctrlKey: true }, 'edit')).toBe('zoom:out');
    expect(at({ key: '0', ctrlKey: true }, 'input')).toBe('zoom:reset');
  });

  it('ヘルプには別名を出さない', () => {
    const keys = helpSections()[0].items.map((i) => i.key);
    expect(keys).toContain('Ctrl++');
    expect(keys).not.toContain('Ctrl+=');
  });
});
