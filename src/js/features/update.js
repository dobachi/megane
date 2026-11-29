// update.js — 自動アップデートの画面（確かめる・入れるのは Rust 側。updater.rs）。
// 起動したときは黙って確かめ、新しい版があればヘッダーにボタンを出す。設定からも確かめられる。

import { el } from '../core/dom.js';
import { renderMarkdown } from './mdview.js';

/**
 * @param {{invoke: Function, status: Function, quiet?: boolean}} deps
 * @returns {Promise<object|null>} 新しい版の情報（無ければ null）
 */
export async function checkUpdate({ invoke, status, quiet = false }) {
  let info;
  try {
    info = await invoke('update_check');
  } catch (e) {
    // 起動時はオフラインや開発中のビルドで失敗しうるので、黙る
    if (!quiet) status(`更新を確かめられない: ${e?.message ?? e}`, true);
    return null;
  }
  const badge = document.getElementById('update');
  if (!info) {
    if (badge) badge.hidden = true;
    if (!quiet) status('最新の版を使っている');
    return null;
  }
  if (badge) {
    badge.textContent = `新しい版 v${info.version}`;
    badge.hidden = false;
    badge.onclick = () => openUpdate({ invoke, status, info });
  }
  if (!quiet) openUpdate({ invoke, status, info });
  return info;
}

/** 新しい版の説明と、入れる（または手動の更新へ案内する）窓。 */
export function openUpdate({ invoke, status, info }) {
  const d = document;
  const close = () => back.remove();
  const notes = el(d, 'div', { class: 'update-notes' }, renderMarkdown(d, info.notes ?? ''));
  const cancel = el(d, 'button', {}, ['閉じる']);
  cancel.addEventListener('click', close);
  let action;
  if (info.can_install) {
    action = el(d, 'button', { class: 'primary' }, ['更新して再起動']);
    action.addEventListener('click', async () => {
      action.disabled = true;
      action.textContent = '入れている…';
      try {
        await invoke('update_install'); // 成功すれば再起動するので戻らない
      } catch (e) {
        action.disabled = false;
        action.textContent = '更新して再起動';
        status(`更新できない: ${e?.message ?? e}`, true);
      }
    });
  } else {
    action = el(d, 'button', { class: 'primary' }, ['リリースページの URL をコピー']);
    action.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(info.release_page);
        status('リリースページの URL をコピーした');
      } catch {
        status(info.release_page);
      }
    });
  }
  const how = info.can_install
    ? []
    : [
        el(d, 'p', { class: 'muted' }, [
          'この形式（deb / rpm）の更新には管理者の権限が要るが、この環境（WSL など）では認証できないので、アプリの中では入れられない。リリースページから入れ直す: ',
          el(d, 'code', {}, [info.release_page]),
        ]),
      ];
  const dialog = el(d, 'div', { class: 'dialog update' }, [
    el(d, 'div', { class: 'dialog-title' }, [
      `新しい版 v${info.version}（いまは v${info.current}）`,
    ]),
    el(d, 'div', { class: 'update-body' }, [notes, ...how]),
    el(d, 'div', { class: 'settings-actions' }, [action, cancel]),
  ]);
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-label', '新しい版');
  const back = el(d, 'div', { class: 'overlay' }, [dialog]);
  back.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    }
  });
  d.body.append(back);
  action.focus();
}
