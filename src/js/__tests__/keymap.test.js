import { describe, it, expect } from 'vitest';
import { normalizeKey, resolveKey, keyGuide, helpSections, modeFor } from '../core/keymap.js';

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
    const norm = (k) => k.replace('Ctrl+T', 'Ctrl+t').replace('Alt+←', 'Alt+ArrowLeft');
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
