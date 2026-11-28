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
