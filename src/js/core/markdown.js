// markdown.js — AI の回答の Markdown を、描画用の木に分ける（純粋関数）。
//
// HTML は一切通さない（NFR-16）。描く側は、この木を el()（textContent）だけで DOM にする。
// 扱うのは回答によく出る形だけ: 見出し・段落・コードブロック・箇条書き（入れ子）・引用・表・区切り線、
// 行内のコード・太字・斜体・リンク（リンク先は開かせず、文字として持つ）。

/**
 * @typedef {{type: 'text', text: string} | {type: 'code', text: string}
 *   | {type: 'strong', children: Inline[]} | {type: 'em', children: Inline[]}
 *   | {type: 'link', children: Inline[], url: string}} Inline
 * @typedef {{type: 'heading', level: number, text: string} | {type: 'para', text: string}
 *   | {type: 'code', lang: string, text: string} | {type: 'hr'}
 *   | {type: 'quote', blocks: Block[]}
 *   | {type: 'list', ordered: boolean, start: number, items: Array<{text: string, children: Block[]}>}
 *   | {type: 'table', header: string[], rows: string[][]}} Block
 */

const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([\w+#.-]*)/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const HR = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$|^\s*\|\s*:?-+:?\s*\|\s*$/;

const indentOf = (s) => s.match(/^\s*/)[0].replace(/\t/g, '    ').length;

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
}

/** 段落の続きでなくなる行（ほかのブロックの始まり）か。 */
function startsBlock(line, next) {
  return (
    FENCE.test(line) ||
    HEADING.test(line) ||
    HR.test(line) ||
    ITEM.test(line) ||
    QUOTE.test(line) ||
    (line.includes('|') && next !== undefined && TABLE_SEP.test(next))
  );
}

/**
 * @param {string} src
 * @returns {Block[]}
 */
export function parseMarkdown(src) {
  const lines = String(src ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n');
  return parseLines(lines);
}

function parseLines(lines) {
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = line.match(FENCE);
    if (fence) {
      const mark = fence[1];
      const body = [];
      i++;
      // 閉じが無ければ最後までをコードとする（応答の途中でも崩さない）
      while (i < lines.length && !lines[i].trim().startsWith(mark)) body.push(lines[i++]);
      i++;
      blocks.push({ type: 'code', lang: fence[2] ?? '', text: body.join('\n') });
      continue;
    }
    const h = line.match(HEADING);
    if (h) {
      blocks.push({ type: 'heading', level: h[1].length, text: h[2] });
      i++;
      continue;
    }
    if (HR.test(line)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }
    if (QUOTE.test(line)) {
      const body = [];
      while (i < lines.length && QUOTE.test(lines[i])) body.push(lines[i++].match(QUOTE)[1]);
      blocks.push({ type: 'quote', blocks: parseLines(body) });
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
      const header = splitRow(line);
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        rows.push(splitRow(lines[i++]));
      }
      blocks.push({ type: 'table', header, rows });
      continue;
    }
    if (ITEM.test(line)) {
      const [block, next] = parseList(lines, i);
      blocks.push(block);
      i = next;
      continue;
    }
    const para = [line.trim()];
    i++;
    while (i < lines.length && lines[i].trim() && !startsBlock(lines[i], lines[i + 1])) {
      para.push(lines[i++].trim());
    }
    blocks.push({ type: 'para', text: para.join('\n') });
  }
  return blocks;
}

/** lines[start] から始まる箇条書きを読む。返すのは [ブロック, 次の行]。 */
function parseList(lines, start) {
  const first = lines[start].match(ITEM);
  const base = indentOf(first[1]);
  const ordered = /\d/.test(first[2]);
  const block = { type: 'list', ordered, start: ordered ? parseInt(first[2], 10) : 1, items: [] };
  let i = start;
  while (i < lines.length) {
    const line = lines[i];
    const m = line.match(ITEM);
    if (m && indentOf(m[1]) === base && /\d/.test(m[2]) === ordered) {
      // 項目の続き（深い字下げの行）を集め、その中を入れ子として読む
      const text = [m[3]];
      const inner = [];
      i++;
      while (i < lines.length) {
        const l = lines[i];
        if (!l.trim()) {
          // 空行のあとが字下げされた続きなら、項目の中に含める
          if (i + 1 < lines.length && indentOf(lines[i + 1]) > base && lines[i + 1].trim()) {
            inner.push('');
            i++;
            continue;
          }
          break;
        }
        if (indentOf(l) > base) {
          if (!inner.length && !ITEM.test(l) && !FENCE.test(l)) text.push(l.trim());
          else inner.push(l);
          i++;
          continue;
        }
        if (ITEM.test(l)) break; // 同じか浅い深さの次の項目
        // 字下げの無い続きの行（怠惰な継続）
        if (!startsBlock(l, lines[i + 1]) && !inner.length) {
          text.push(l.trim());
          i++;
          continue;
        }
        break;
      }
      const cut = Math.min(...inner.filter((l) => l.trim()).map(indentOf), Infinity);
      block.items.push({
        text: text.join('\n'),
        children: inner.length
          ? parseLines(inner.map((l) => l.slice(Math.min(cut, indentOf(l)))))
          : [],
      });
      continue;
    }
    break;
  }
  return [block, i];
}

/**
 * 行内の書式を分ける。
 * @param {string} src
 * @returns {Inline[]}
 */
export function parseInline(src) {
  const s = String(src ?? '');
  const out = [];
  let buf = '';
  const flush = () => {
    if (buf) out.push({ type: 'text', text: buf });
    buf = '';
  };
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '\\' && i + 1 < s.length && /[\\`*_[\]()#+\-.!|>~]/.test(s[i + 1])) {
      buf += s[i + 1];
      i += 2;
      continue;
    }
    if (c === '`') {
      const n = s.slice(i).match(/^`+/)[0].length;
      const close = s.indexOf('`'.repeat(n), i + n);
      if (close > 0) {
        flush();
        let t = s.slice(i + n, close);
        if (/^ .* $/.test(t)) t = t.slice(1, -1);
        out.push({ type: 'code', text: t });
        i = close + n;
        continue;
      }
    }
    if ((c === '*' || c === '_') && s[i + 1] === c) {
      const close = s.indexOf(c + c, i + 2);
      if (close > i + 2) {
        flush();
        out.push({ type: 'strong', children: parseInline(s.slice(i + 2, close)) });
        i = close + 2;
        continue;
      }
    }
    if (c === '*' || (c === '_' && !/\w/.test(s[i - 1] ?? ''))) {
      // 斜体: 直後が空白なら記号として扱う（「a * b」の掛け算など）
      const close = s.indexOf(c, i + 1);
      const okClose = close > i + 1 && (c === '*' || !/\w/.test(s[close + 1] ?? ''));
      if (okClose && !/\s/.test(s[i + 1]) && !/\s/.test(s[close - 1])) {
        flush();
        out.push({ type: 'em', children: parseInline(s.slice(i + 1, close)) });
        i = close + 1;
        continue;
      }
    }
    if (c === '[') {
      // リンク先の中の括弧は1段まで受ける（wiki の URL など）
      const m = s.slice(i).match(/^\[([^\]]*)\]\(((?:[^()\s]|\([^()\s]*\))*)(?:\s+"[^"]*")?\)/);
      if (m) {
        flush();
        out.push({ type: 'link', children: parseInline(m[1]), url: m[2] });
        i += m[0].length;
        continue;
      }
    }
    buf += c;
    i++;
  }
  flush();
  return out;
}

// ---- 引用ボタンの目印 ----
//
// 回答の中の引用（segment() が見つけた範囲）を、私用領域の1文字に置き換えてから解析する。
// 描く側はその文字を引用ボタンに戻す。書式の中（`…` や **…**）にあっても崩れない。

const MARK_BASE = 0xe000;
const MARK_MAX = 0x1000;

/**
 * @param {Array<{kind: 'text', text: string} | {kind: 'cite', citation: object}>} parts
 * @returns {{text: string, cites: object[]}}
 */
export function markCitations(parts) {
  const cites = [];
  let text = '';
  for (const p of parts) {
    if (p.kind === 'text') {
      text += p.text;
    } else if (cites.length < MARK_MAX) {
      text += String.fromCharCode(MARK_BASE + cites.length);
      cites.push(p.citation);
    } else {
      text += p.citation.text;
    }
  }
  return { text, cites };
}

/**
 * 文字列を、ふつうの文字と目印（引用の番号）に分ける。
 * @returns {Array<string | number>}
 */
export function splitMarks(s) {
  const out = [];
  let buf = '';
  for (const ch of String(s)) {
    const n = ch.charCodeAt(0) - MARK_BASE;
    if (ch.length === 1 && n >= 0 && n < MARK_MAX) {
      if (buf) out.push(buf);
      buf = '';
      out.push(n);
    } else {
      buf += ch;
    }
  }
  if (buf) out.push(buf);
  return out;
}
