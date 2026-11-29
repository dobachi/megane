// settings.js — 設定画面（v s / ヘッダーの ⚙）。表示の好みと AI の上限（NFR-12）。

import { el } from '../core/dom.js';
import { themeLabel } from '../core/theme.js';
import {
  cursorLabel,
  CURSOR_STYLES,
  LIMIT_FIELDS,
  parseLimit,
  ZOOM_STEPS,
  zoomLabel,
} from '../core/prefs.js';

/**
 * @param {{invoke: Function, get: () => {theme: string, cursor: string, keyguide: boolean, zoom: number},
 *   setTheme: Function, setCursor: Function, setKeyguide: Function, setZoom: Function,
 *   status: Function}} deps
 */
export function openSettings({
  invoke,
  get,
  setTheme,
  setCursor,
  setKeyguide,
  setZoom,
  checkUpdate,
  status,
}) {
  const d = document;
  const cur = get();
  const close = () => back.remove();

  const select = (options, value, label, onChange) => {
    const s = el(d, 'select', { class: 'settings-select' });
    s.setAttribute('aria-label', label);
    for (const [v, text] of options) {
      const o = el(d, 'option', {}, [text]);
      o.value = v;
      o.selected = v === value;
      s.append(o);
    }
    s.addEventListener('change', () => onChange(s.value));
    return s;
  };
  const row = (label, control, note) =>
    el(d, 'label', { class: 'settings-row' }, [
      el(d, 'span', { class: 'settings-label' }, [label]),
      control,
      ...(note ? [el(d, 'span', { class: 'muted small settings-note' }, [note])] : []),
    ]);

  const theme = select(
    ['system', 'dark', 'light'].map((m) => [m, themeLabel(m)]),
    cur.theme,
    'テーマ',
    setTheme,
  );
  const cursor = select(
    CURSOR_STYLES.map((c) => [c, cursorLabel(c)]),
    cur.cursor,
    'カーソル移動',
    setCursor,
  );
  const zoom = select(
    ZOOM_STEPS.map((z) => [String(z), zoomLabel(z)]),
    String(cur.zoom ?? 1),
    '文字の大きさ',
    (v) => setZoom(Number(v)),
  );
  const guide = el(d, 'input', {});
  guide.type = 'checkbox';
  guide.checked = cur.keyguide;
  guide.addEventListener('change', () => setKeyguide(guide.checked));

  const inputs = {};
  const limitRows = LIMIT_FIELDS.map((f) => {
    const i = el(d, 'input', { class: 'settings-num' });
    i.inputMode = 'numeric';
    i.setAttribute('aria-label', f.label);
    inputs[f.key] = i;
    return row(f.label, i, `${f.min}〜${f.max}`);
  });
  invoke('ai_limits_get')
    .then((l) => {
      for (const f of LIMIT_FIELDS) inputs[f.key].value = String(l[f.key] ?? '');
    })
    .catch(() => {});

  const save = el(d, 'button', { class: 'primary' }, ['上限を保存']);
  save.addEventListener('click', async () => {
    const limits = {};
    for (const f of LIMIT_FIELDS) {
      const v = parseLimit(inputs[f.key].value, f);
      if (v === null) return status(`「${f.label}」は数字で入れる`, true);
      limits[f.key] = v;
    }
    try {
      const saved = await invoke('ai_limits_set', { limits });
      for (const f of LIMIT_FIELDS) inputs[f.key].value = String(saved[f.key]);
      status('AI の上限を保存した');
    } catch (e) {
      status(`保存できない: ${e?.message ?? e}`, true);
    }
  });
  const updateBtn = el(d, 'button', {}, ['更新を確かめる']);
  updateBtn.addEventListener('click', () => {
    close();
    checkUpdate?.();
  });
  const done = el(d, 'button', {}, ['閉じる']);
  done.addEventListener('click', close);

  const dialog = el(d, 'div', { class: 'dialog settings' }, [
    el(d, 'div', { class: 'dialog-title' }, ['設定']),
    el(d, 'div', { class: 'settings-section' }, ['表示と操作']),
    row('テーマ', theme),
    row(
      'カーソル移動',
      cursor,
      'Vim 風: 閲覧モードで h j k l・w b・0 ^ $・gg G・{ }・%・Ctrl+D/U（回数つき）。i でも編集',
    ),
    row('文字の大きさ', zoom, 'Ctrl++ / Ctrl+- / Ctrl+0、Ctrl+ホイールでも変えられる'),
    row('キーガイド', guide),
    el(d, 'div', { class: 'settings-section' }, ['AI の上限（超えたらそこで止めて答えさせる）']),
    ...limitRows,
    el(d, 'div', { class: 'settings-actions' }, [save, updateBtn, done]),
  ]);
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-label', '設定');
  const back = el(d, 'div', { class: 'overlay' }, [dialog]);
  back.addEventListener('click', (e) => e.target === back && close());
  back.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    }
  });
  d.body.append(back);
  theme.focus();
  return close;
}
