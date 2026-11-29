// session.js — プロジェクトごとの前回の状態（開いていたファイル・カーソル・右の区画）。純粋関数。
// WebView の localStorage に、プロジェクトのルートごとのキーで置く。

const PREFIX = 'megane.session:';
const PANELS = ['analysis', 'pins', 'chat'];

export function sessionKey(root) {
  return `${PREFIX}${root}`;
}

/**
 * 保存する形にそろえる。開いていなければ path は null。
 * @param {{path?: string|null, line?: number, col?: number, pane?: string}} s
 */
export function makeSession({ path = null, line = 1, col = 1, pane = 'analysis' } = {}) {
  const pos = (n) => (Number.isInteger(n) && n > 0 ? n : 1);
  return {
    path: typeof path === 'string' && path ? path : null,
    line: pos(line),
    col: pos(col),
    pane: PANELS.includes(pane) ? pane : 'analysis',
  };
}

/** 読む。無い・壊れている・形が違うときは null。 */
export function loadSession(storage, root) {
  try {
    const raw = storage?.getItem(sessionKey(root));
    if (!raw) return null;
    const v = JSON.parse(raw);
    return v && typeof v === 'object' ? makeSession(v) : null;
  } catch {
    return null;
  }
}

export function storeSession(storage, root, s) {
  try {
    storage?.setItem(sessionKey(root), JSON.stringify(makeSession(s)));
  } catch {
    // 保存できなくても使える
  }
}

/**
 * 前回のファイルを開いてよいか。いまの一覧に無いもの（消えた・名前が変わった）は開かない。
 * @param {{path: string|null}|null} s
 * @param {string[]} files
 */
export function restorablePath(s, files) {
  return s?.path && files.includes(s.path) ? s.path : null;
}
