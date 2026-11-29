// handoff.js — 開発用 AI への依頼文（C-15, FR-22）。GUI だけで作る（D-23）。
//
// 人が書くのは目的・方針案・制約・未解決。根拠はチャットの引用と確認済みのピンから選び、
// 影響範囲と確認手順は Rust 側が道具で埋める。出来た Markdown は人が読んでからコピー・保存する。

import { el } from '../core/dom.js';
import { evidenceOptions } from '../core/pinview.js';

export async function openHandoff({ invoke, target, status }) {
  const d = document;
  let sources;
  try {
    sources = await invoke('handoff_sources');
  } catch (e) {
    return status(`材料を集められない: ${e?.message ?? e}`, true);
  }
  const close = () => back.remove();

  const area = (label, placeholder, rows = 2) => {
    const t = el(d, 'textarea', { class: 'handoff-text' });
    t.rows = rows;
    t.placeholder = placeholder;
    t.setAttribute('aria-label', label);
    return { t, row: el(d, 'label', { class: 'handoff-row' }, [el(d, 'span', {}, [label]), t]) };
  };
  const purpose = area('目的（必須）', '何を直す・作るか（1〜3行）', 3);
  const policy = area('方針案', '変更の進め方の案（任意）', 3);
  const constraints = area('制約', '触ってはいけない箇所・守る規約（任意）');
  const unresolved = area('未解決', '調査で決着しなかった点（任意）');

  const useTarget = el(d, 'input', {});
  useTarget.type = 'checkbox';
  useTarget.checked = Boolean(target);
  useTarget.disabled = !target;
  const targetRow = el(d, 'label', { class: 'handoff-check' }, [
    useTarget,
    target
      ? `変更対象: ${target.path}:${target.line}（カーソルの位置。呼び出し元・先・子型を影響範囲に入れる）`
      : '変更対象: なし（ファイルを開いてカーソルを置くと選べる）',
  ]);

  const opts = evidenceOptions(sources);
  const checks = opts.map((o) => {
    const c = el(d, 'input', {});
    c.type = 'checkbox';
    c.checked = Boolean(o.evidence);
    c.disabled = !o.evidence;
    // 選べない理由は、ツールチップだけでなく行の中にも出す（マウスを乗せなくても分かるように。S-8）
    const why = o.reason ? [el(d, 'span', { class: 'handoff-why' }, [` — ${o.reason}`])] : [];
    const lab = el(d, 'label', { class: 'handoff-check' }, [c, o.label, ...why]);
    if (o.reason) lab.title = o.reason;
    if (!o.evidence) lab.classList.add('muted');
    return { c, o, lab };
  });
  const evidenceBox = el(
    d,
    'div',
    { class: 'handoff-evidence' },
    checks.length
      ? checks.map((x) => x.lab)
      : [
          el(d, 'span', { class: 'muted' }, [
            '根拠の候補が無い（チャットの ✓ の引用か、確認済みのピンが要る）',
          ]),
        ],
  );

  const out = el(d, 'textarea', { class: 'handoff-out' });
  out.readOnly = false;
  out.setAttribute('aria-label', '依頼文');
  out.hidden = true;
  const warn = el(d, 'ul', { class: 'handoff-warn' });

  const build = el(d, 'button', { class: 'primary' }, ['作成']);
  const copyBtn = el(d, 'button', {}, ['コピー']);
  const saveBtn = el(d, 'button', {}, ['.megane/handoff/ に保存']);
  const cancel = el(d, 'button', {}, ['閉じる']);
  copyBtn.disabled = true;
  saveBtn.disabled = true;

  build.addEventListener('click', async () => {
    const input = {
      purpose: purpose.t.value,
      policy: policy.t.value,
      constraints: constraints.t.value,
      unresolved: unresolved.t.value,
      target: useTarget.checked ? target : null,
      evidence: checks.filter((x) => x.c.checked && x.o.evidence).map((x) => x.o.evidence),
      depth: 2,
    };
    try {
      const h = await invoke('handoff_build', { input });
      out.value = h.markdown;
      out.hidden = false;
      warn.replaceChildren(...h.warnings.map((w) => el(d, 'li', {}, [`⚠ ${w}`])));
      copyBtn.disabled = false;
      saveBtn.disabled = false;
      status('依頼文を作った。読んで直してからコピー・保存する');
    } catch (e) {
      status(`作れない: ${e?.message ?? e}`, true);
    }
  });
  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(out.value);
      status('依頼文をコピーした');
    } catch {
      status('クリップボードに書けない', true);
    }
  });
  saveBtn.addEventListener('click', async () => {
    try {
      const path = await invoke('handoff_save', { markdown: out.value });
      status(`保存した: ${path}`);
    } catch (e) {
      status(`保存できない: ${e?.message ?? e}`, true);
    }
  });
  cancel.addEventListener('click', close);

  const dialog = el(d, 'div', { class: 'dialog handoff' }, [
    el(d, 'div', { class: 'dialog-title' }, ['開発用 AI への依頼文']),
    el(d, 'div', { class: 'handoff-body' }, [
      purpose.row,
      targetRow,
      el(d, 'div', { class: 'settings-section' }, ['根拠']),
      evidenceBox,
      policy.row,
      constraints.row,
      unresolved.row,
      warn,
      out,
    ]),
    el(d, 'div', { class: 'settings-actions' }, [build, copyBtn, saveBtn, cancel]),
  ]);
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-label', '依頼文');
  const back = el(d, 'div', { class: 'overlay' }, [dialog]);
  back.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    }
  });
  d.body.append(back);
  purpose.t.focus();
}
