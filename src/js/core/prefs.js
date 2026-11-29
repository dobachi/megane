// prefs.js — 画面の好み（WebView の localStorage に置く）。AI の上限は Rust 側の設定にある。

export const CURSOR_KEY = 'megane.cursor';
export const CURSOR_STYLES = ['standard', 'vim'];

export function cursorLabel(style) {
  return style === 'vim' ? 'Vim 風' : '標準';
}

export function loadCursor(storage) {
  try {
    const v = storage?.getItem(CURSOR_KEY);
    return CURSOR_STYLES.includes(v) ? v : 'standard';
  } catch {
    return 'standard';
  }
}

export function storeCursor(style, storage) {
  try {
    storage?.setItem(CURSOR_KEY, CURSOR_STYLES.includes(style) ? style : 'standard');
  } catch {
    // 保存できなくても切り替え自体は効かせる
  }
}

/** 設定画面の数値欄を読む。空や数字でないものは null（その項目は変えない）。 */
export function parseLimit(text, { min, max }) {
  const s = String(text ?? '').trim();
  if (!/^\d+$/.test(s)) return null;
  return Math.min(Math.max(Number(s), min), max);
}

/** AI の上限の欄（Rust 側の Limits::clamped と同じ範囲）。 */
export const LIMIT_FIELDS = [
  { key: 'max_tool_calls', label: '道具呼び出し（1回の質問あたり）', min: 1, max: 200 },
  { key: 'max_rounds', label: 'AI との往復（1回の質問あたり）', min: 1, max: 50 },
  { key: 'max_tokens', label: 'トークン（1回の質問あたり、入力＋出力）', min: 1000, max: 5000000 },
];

// ---- 文字の大きさ（画面全体の拡大率。webview のズームで変える） ----

export const ZOOM_KEY = 'megane.zoom';
/** 選べる拡大率。ブラウザの拡大と同じ刻み。 */
export const ZOOM_STEPS = [0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];

export function zoomLabel(z) {
  return `${Math.round(z * 100)}%`;
}

/** 刻みに無い値は、いちばん近い刻みにそろえる。 */
function nearestStep(z) {
  const n = Number(z);
  if (!Number.isFinite(n)) return 1;
  return ZOOM_STEPS.reduce((a, b) => (Math.abs(b - n) < Math.abs(a - n) ? b : a));
}

/**
 * 次の拡大率。dir が 1 なら大きく、-1 なら小さく、0 なら 100% に戻す。端では止まる。
 * @param {number} current
 * @param {-1|0|1} dir
 */
export function stepZoom(current, dir) {
  if (dir === 0) return 1;
  const i = ZOOM_STEPS.indexOf(nearestStep(current));
  return ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, Math.max(0, i + dir))];
}

export function loadZoom(storage) {
  try {
    const v = storage?.getItem(ZOOM_KEY);
    return v === null || v === undefined ? 1 : nearestStep(v);
  } catch {
    return 1;
  }
}

export function storeZoom(z, storage) {
  try {
    storage?.setItem(ZOOM_KEY, String(nearestStep(z)));
  } catch {
    // 保存できなくても、その場の拡大は効かせる
  }
}
