// diagram.js — AI の回答の ```mermaid を図にする。
//
// 安全のため次を重ねる（AI の回答は信頼できない入力）:
//   1. Mermaid は最も厳しい設定（securityLevel: 'strict'）で、ラベルに HTML を使わない（htmlLabels: false）
//   2. 出てきた SVG は core/svgsafe.js で洗ってから入れる（script・foreignObject・on…・外への参照を除く）
//   3. CSP（script-src 'self'）がインラインのスクリプトとイベント属性を止める
// Mermaid は大きいので、図が出てきたときに初めて読み込む（esbuild の分割で別のチャンク）。

import { el } from '../core/dom.js';
import { sanitizeSvg } from '../core/svgsafe.js';

let engine = null;
let queue = Promise.resolve();
let seq = 0;

function isDark() {
  const t = document.documentElement.dataset.theme;
  if (t) return t === 'dark';
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
}

async function loadEngine() {
  if (!engine) engine = (await import('mermaid')).default;
  engine.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    htmlLabels: false,
    flowchart: { htmlLabels: false },
    theme: isDark() ? 'dark' : 'default',
    fontFamily: 'inherit',
  });
  return engine;
}

/** 1つずつ順に描く（Mermaid は同時に描くと崩れることがある）。 */
function render(code) {
  const run = queue.then(async () => {
    const m = await loadEngine();
    const { svg } = await m.render(`megane-mermaid-${++seq}`, code);
    return svg;
  });
  queue = run.catch(() => {});
  return run;
}

/**
 * 図の部品。描き終わるまではコードを見せ、描けたら図に置き換える。描けなければ理由とコードを残す。
 * @param {Document} d
 * @param {string} code
 */
export function diagramFigure(d, code) {
  const pre = el(d, 'pre', { class: 'md-pre' }, [el(d, 'code', {}, [code])]);
  const note = el(d, 'div', { class: 'muted small' }, ['図を描いている…']);
  const fig = el(d, 'figure', { class: 'md-diagram' }, [note, pre]);
  render(code)
    .then((svgText) => {
      const svg = sanitizeSvg(svgText, d);
      if (!svg) throw new Error('SVG にならなかった');
      svg.removeAttribute('height');
      svg.style.maxWidth = '100%';
      const showCode = el(d, 'button', { class: 'md-diagram-toggle' }, ['コード']);
      pre.hidden = true;
      showCode.addEventListener('click', () => {
        pre.hidden = !pre.hidden;
        showCode.textContent = pre.hidden ? 'コード' : '図だけ';
      });
      fig.replaceChildren(el(d, 'div', { class: 'md-diagram-svg' }, [svg]), showCode, pre);
    })
    .catch((e) => {
      note.textContent = `図にできない（コードのまま出す）: ${String(e?.message ?? e).split('\n')[0]}`;
    });
  return fig;
}
