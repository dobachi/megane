// sendlog.js — OpenRouter に送った中身を画面で確かめる（S-9, NFR-07, D-18）。
// 送った本文をそのまま見せる。文字はすべて el()（textContent）で描く（NFR-16）。

import { el } from '../core/dom.js';
import { summarizeSend } from '../core/sendlog.js';

export async function openSendLog({ invoke, status }) {
  const d = document;
  let entries;
  try {
    entries = await invoke('ai_send_log');
  } catch (e) {
    return status(`送信ログを読めない: ${e?.message ?? e}`, true);
  }
  const close = () => back.remove();

  const filter = el(d, 'input', { class: 'sendlog-filter' });
  filter.placeholder = '文字を含む送信だけに絞る（秘密が送られていないかの確認に）';
  filter.setAttribute('aria-label', '送信ログを絞り込む');
  const count = el(d, 'span', { class: 'muted sendlog-count' });

  const items = entries.map((entry) => {
    const s = summarizeSend(entry);
    const body = JSON.stringify(entry.request, null, 2);
    const pre = el(d, 'pre', { class: 'sendlog-body' });
    const det = el(d, 'details', { class: 'sendlog-item' }, [
      el(d, 'summary', {}, [
        el(d, 'span', { class: 'sendlog-time' }, [s.time]),
        ` ${s.added} `,
        el(d, 'span', { class: 'muted' }, [`· ${s.model} · ${s.messages} 通 · ${s.chars} 字`]),
      ]),
      pre,
    ]);
    // 本文は大きいので、開いたときに描く
    det.addEventListener('toggle', () => {
      if (det.open && !pre.textContent) pre.textContent = body;
    });
    return { det, body };
  });

  const list = el(
    d,
    'div',
    { class: 'sendlog-list' },
    items.length
      ? items.map((x) => x.det)
      : [el(d, 'p', { class: 'muted' }, ['このプロジェクトから送った記録は無い'])],
  );

  const apply = () => {
    const q = filter.value;
    let n = 0;
    for (const x of items) {
      const hit = !q || x.body.includes(q);
      x.det.hidden = !hit;
      if (hit) n++;
    }
    count.textContent = q ? `「${q}」を含む送信: ${n} / ${items.length} 件` : `${items.length} 件`;
  };
  filter.addEventListener('input', apply);
  apply();

  const cancel = el(d, 'button', {}, ['閉じる']);
  cancel.addEventListener('click', close);

  const dialog = el(d, 'div', { class: 'dialog sendlog' }, [
    el(d, 'div', { class: 'dialog-title' }, ['送信ログ']),
    el(d, 'p', { class: 'muted sendlog-note' }, [
      'このプロジェクトから OpenRouter に送った中身そのもの（新しい順・最大 50 件）。1回の質問で、道具を呼ぶたびに会話全体を送り直す。記録は 30 日で消える。',
    ]),
    el(d, 'div', { class: 'sendlog-tools' }, [filter, count]),
    list,
    el(d, 'div', { class: 'settings-actions' }, [cancel]),
  ]);
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-label', '送信ログ');
  const back = el(d, 'div', { class: 'overlay' }, [dialog]);
  back.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    }
  });
  d.body.append(back);
  filter.focus();
}
