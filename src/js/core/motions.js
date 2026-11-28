// motions.js — Vim 風のカーソル移動（閲覧モード）。エディタに依存しない純粋関数。
//
// 位置は { line: 1始まり, ch: 0始まりのコードポイント位置 }。`goal` は上下移動で保つ列。
// 文書は行の配列で受け取る（各行は文字列）。

const isSpace = (c) => c === undefined || /\s/u.test(c);
const isWord = (c) => /[\p{L}\p{N}_]/u.test(c);
/** 文字の種類: 0=空白, 1=単語, 2=記号 */
function cls(c) {
  if (isSpace(c)) return 0;
  return isWord(c) ? 1 : 2;
}

const PAIRS = { '(': ')', '[': ']', '{': '}' };
const CLOSERS = { ')': '(', ']': '[', '}': '{' };

export const MOTIONS = [
  'left',
  'right',
  'up',
  'down',
  'wordNext',
  'wordPrev',
  'lineStart',
  'firstNonBlank',
  'lineEnd',
  'top',
  'bottom',
  'paraPrev',
  'paraNext',
  'halfDown',
  'halfUp',
  'matchBracket',
];

/**
 * @param {string[]} text 行の配列
 * @param {{line: number, ch: number, goal?: number}} pos
 * @param {string} motion MOTIONS のどれか
 * @param {{count?: number|null, page?: number}} opts count は回数（top/bottom では行番号）、page は画面の行数
 * @returns {{line: number, ch: number, goal: number}}
 */
export function move(text, pos, motion, { count = null, page = 30 } = {}) {
  const lines = text.map((t) => [...t]);
  if (!lines.length) lines.push([]);
  const last = lines.length - 1;
  let l = Math.min(Math.max(pos.line - 1, 0), last);
  let c = Math.max(0, pos.ch);
  const goal = pos.goal ?? c;
  const n = Math.max(1, count ?? 1);
  const len = (i) => lines[i].length;
  const clampCh = (i, ch) => Math.min(ch, Math.max(len(i) - 1, 0));
  const out = (line, ch, g) => ({ line: line + 1, ch, goal: g ?? ch });
  c = clampCh(l, c);

  const vertical = (delta) => {
    const nl = Math.min(Math.max(l + delta, 0), last);
    return out(nl, clampCh(nl, goal), goal);
  };

  switch (motion) {
    case 'left':
      return out(l, Math.max(0, c - n));
    case 'right':
      return out(l, clampCh(l, c + n));
    case 'up':
      return vertical(-n);
    case 'down':
      return vertical(n);
    case 'halfDown':
      return vertical(Math.max(1, Math.floor(page / 2)) * n);
    case 'halfUp':
      return vertical(-Math.max(1, Math.floor(page / 2)) * n);
    case 'lineStart':
      return out(l, 0);
    case 'firstNonBlank':
      return out(l, firstNonBlank(lines[l]));
    case 'lineEnd':
      return out(l, Math.max(len(l) - 1, 0), Infinity);
    case 'top': {
      const t = count ? Math.min(count - 1, last) : 0;
      return out(t, firstNonBlank(lines[t]));
    }
    case 'bottom': {
      const t = count ? Math.min(count - 1, last) : last;
      return out(t, firstNonBlank(lines[t]));
    }
    case 'paraNext': {
      for (let k = 0; k < n; k++) {
        let i = l + 1;
        while (i <= last && !blank(lines[i])) i++;
        // 連続した空行は1つの区切りとして飛ばす
        if (i <= last && i === l + 1) {
          while (i <= last && blank(lines[i])) i++;
          while (i <= last && !blank(lines[i])) i++;
        }
        l = Math.min(i, last);
      }
      return out(l, l === last && !blank(lines[l]) ? Math.max(len(l) - 1, 0) : 0);
    }
    case 'paraPrev': {
      for (let k = 0; k < n; k++) {
        let i = l - 1;
        while (i >= 0 && !blank(lines[i])) i--;
        if (i >= 0 && i === l - 1) {
          while (i >= 0 && blank(lines[i])) i--;
          while (i >= 0 && !blank(lines[i])) i--;
        }
        l = Math.max(i, 0);
      }
      return out(l, 0);
    }
    case 'wordNext': {
      let p = { l, c };
      for (let k = 0; k < n; k++) p = wordNext(lines, p);
      return out(p.l, p.c);
    }
    case 'wordPrev': {
      let p = { l, c };
      for (let k = 0; k < n; k++) p = wordPrev(lines, p);
      return out(p.l, p.c);
    }
    case 'matchBracket': {
      const m = matchBracket(lines, l, c);
      return m ? out(m.l, m.c) : out(l, c);
    }
    default:
      return out(l, c, goal);
  }
}

function blank(chars) {
  return chars.every((ch) => isSpace(ch));
}

function firstNonBlank(chars) {
  const i = chars.findIndex((ch) => !isSpace(ch));
  return i < 0 ? Math.max(chars.length - 1, 0) : i;
}

function wordNext(lines, { l, c }) {
  const last = lines.length - 1;
  const start = cls(lines[l][c]);
  if (start !== 0) while (c < lines[l].length && cls(lines[l][c]) === start) c++;
  for (;;) {
    if (c >= lines[l].length) {
      if (l === last) return { l, c: Math.max(lines[l].length - 1, 0) };
      l++;
      c = 0;
      if (lines[l].length === 0) return { l, c: 0 };
      continue;
    }
    if (cls(lines[l][c]) === 0) {
      c++;
      continue;
    }
    return { l, c };
  }
}

function wordPrev(lines, { l, c }) {
  const prev = (p) => {
    if (p.c > 0) return { l: p.l, c: p.c - 1 };
    if (p.l > 0) return { l: p.l - 1, c: lines[p.l - 1].length };
    return null;
  };
  let p = prev({ l, c });
  if (!p) return { l, c };
  for (;;) {
    if (lines[p.l].length === 0) return { l: p.l, c: 0 };
    if (cls(lines[p.l][p.c]) !== 0) break;
    const q = prev(p);
    if (!q) return { l: 0, c: 0 };
    p = q;
  }
  const k = cls(lines[p.l][p.c]);
  while (p.c > 0 && cls(lines[p.l][p.c - 1]) === k) p.c--;
  return p;
}

/** カーソル位置かその右にある最初の括弧の対応を探す（文字列やコメントは区別しない）。 */
function matchBracket(lines, l, c) {
  let i = c;
  while (i < lines[l].length && !PAIRS[lines[l][i]] && !CLOSERS[lines[l][i]]) i++;
  if (i >= lines[l].length) return null;
  const ch = lines[l][i];
  const forward = Boolean(PAIRS[ch]);
  const open = forward ? ch : CLOSERS[ch];
  const close = forward ? PAIRS[ch] : ch;
  let depth = 0;
  let pl = l;
  let pc = i;
  for (;;) {
    const x = lines[pl][pc];
    if (x === open) depth += forward ? 1 : -1;
    else if (x === close) depth += forward ? -1 : 1;
    if (depth === 0) return { l: pl, c: pc };
    if (forward) {
      pc++;
      while (pc >= lines[pl].length) {
        pl++;
        pc = 0;
        if (pl >= lines.length) return null;
      }
    } else {
      pc--;
      while (pc < 0) {
        pl--;
        if (pl < 0) return null;
        pc = lines[pl].length - 1;
      }
    }
  }
}

/**
 * 回数の入力（Vim の `5j` など）。数字なら新しい回数を返し、そうでなければ null。
 * 0 は回数の途中でだけ数字として扱う（先頭の 0 は行頭への移動）。
 * @param {string} key
 * @param {string} count これまでに打った回数（無ければ ''）
 */
export function feedCount(key, count) {
  if (/^[1-9]$/.test(key) || (key === '0' && count !== '')) return (count + key).slice(0, 6);
  return null;
}
