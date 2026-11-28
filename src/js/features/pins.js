// pins.js — ピンの区画（C-10, FR-40）。一覧・メモ・確認・削除。保存は Rust 側（.megane/pins.json）。

import { el } from '../core/dom.js';
import { locatedView, pinLocation, firstLine } from '../core/pinview.js';

export function createPins({ root, invoke, openLocation, status }) {
  const d = document;
  const list = el(d, 'ul', { class: 'pin-list' });
  const note = el(d, 'div', { class: 'panel-note muted' }, [
    'm で今の行（選択があれば選択の行）をピンにする。AI が足したピンとリポジトリに入っていたピンは「未確認」で、確かめるまで依頼文に入らない。',
  ]);
  const head = el(d, 'div', { class: 'panel-head' }, [
    el(d, 'span', { class: 'panel-title' }, ['ピン']),
    el(d, 'span', { class: 'muted', id: 'pin-count' }),
  ]);
  root.replaceChildren(head, list, note);

  const err = (e) => status(`${e?.message ?? e}`, true);

  function memoEditor(item, li) {
    const ta = el(d, 'textarea', { class: 'pin-memo-edit' });
    ta.value = item.pin.memo;
    ta.setAttribute('aria-label', 'メモ');
    ta.placeholder = 'メモ（Ctrl+Enter で保存、Esc で取り消し）';
    const save = async () => {
      try {
        await invoke('pin_update', { id: item.pin.id, memo: ta.value });
        await refresh();
      } catch (e) {
        err(e);
      }
    };
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        save();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        refresh();
      }
    });
    ta.addEventListener('blur', save);
    li.querySelector('.pin-memo')?.replaceWith(ta);
    ta.focus();
  }

  function row(item) {
    const p = item.pin;
    const lv = locatedView(p, item.located);
    const loc = el(d, 'button', { class: 'pin-loc' }, [pinLocation(p)]);
    loc.addEventListener('click', () => openLocation({ path: p.path, line: lv.line, col: 1 }));
    const badges = [];
    if (!item.confirmed)
      badges.push(el(d, 'span', { class: 'badge' }, [p.origin === 'ai' ? 'AI・未確認' : '未確認']));
    if (lv.text) badges.push(el(d, 'span', { class: `badge${lv.warn ? ' warn' : ''}` }, [lv.text]));
    const actions = [];
    if (!item.confirmed) {
      const ok = el(d, 'button', {}, ['確認']);
      ok.title = '抜粋とメモを確かめた（依頼文に使えるようになる）';
      ok.addEventListener('click', async () => {
        try {
          await invoke('pin_confirm', { id: p.id });
          await refresh();
        } catch (e) {
          err(e);
        }
      });
      actions.push(ok);
    }
    const edit = el(d, 'button', {}, ['メモ']);
    const del = el(d, 'button', {}, ['外す']);
    del.addEventListener('click', async () => {
      try {
        await invoke('pin_remove', { id: p.id });
        await refresh();
      } catch (e) {
        err(e);
      }
    });
    actions.push(edit, del);
    const li = el(d, 'li', { class: 'pin' }, [
      el(d, 'div', { class: 'pin-top' }, [loc, ...badges]),
      el(d, 'div', { class: 'pin-code' }, [firstLine(p.excerpt)]),
      el(d, 'div', { class: 'pin-memo' }, [p.memo || '（メモなし）']),
      el(d, 'div', { class: 'pin-actions' }, actions),
    ]);
    edit.addEventListener('click', () => memoEditor(item, li));
    li.dataset.id = p.id;
    return { li, item };
  }

  async function refresh(focusId) {
    let items = [];
    try {
      items = await invoke('pins_list');
    } catch (e) {
      err(e);
    }
    const rows = items.map(row);
    list.replaceChildren(...rows.map((r) => r.li));
    const count = d.getElementById('pin-count');
    if (count) count.textContent = items.length ? `${items.length} 件` : '';
    if (!items.length) list.append(el(d, 'li', { class: 'muted pin-empty' }, ['まだピンは無い']));
    const target = rows.find((r) => r.item.pin.id === focusId);
    if (target) memoEditor(target.item, target.li);
  }

  /** ピンを足して、そのメモ欄にカーソルを置く。 */
  async function add(path, start, end) {
    try {
      const pin = await invoke('pin_add', { path, startLine: start, endLine: end, memo: '' });
      status(`ピンにした: ${pinLocation(pin)}`);
      await refresh(pin.id);
    } catch (e) {
      err(e);
    }
  }

  refresh();
  return { refresh, add };
}
