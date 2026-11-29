// mdview.js — Markdown の木（core/markdown.js）を DOM にする。文字はすべて el()（textContent）で描く（NFR-16）。
// 引用の目印（私用領域の1文字）は、citeNode が返す部品（引用ボタン）に置き換える。

import { el } from '../core/dom.js';
import { parseMarkdown, parseInline, splitMarks } from '../core/markdown.js';

/**
 * @param {Document} d
 * @param {string} text markCitations で目印を入れた本文（目印が無くてもよい）
 * @param {{cites?: object[], citeNode?: (c: object) => Node,
 *   diagram?: (lang: string, code: string) => Node|null}} [opts]
 *   diagram: 図の言語（mermaid）のコードブロックを図にする部品を返す。null ならコードのまま
 * @returns {Node[]}
 */
/** 図として描くコードブロックの言語。 */
const DIAGRAM_LANGS = new Set(['mermaid']);

export function renderMarkdown(d, text, { cites = [], citeNode, diagram } = {}) {
  // 目印を戻す。引用ボタンを作れないとき（コードブロックの中など）は引用の文字に戻す
  const marks = (s, asText = false) =>
    splitMarks(s).map((p) => {
      if (typeof p === 'string') return d.createTextNode(p);
      const c = cites[p];
      if (!c) return d.createTextNode('');
      return asText || !citeNode ? d.createTextNode(c.text) : citeNode(c);
    });
  const onlyMark = (s) => {
    const parts = splitMarks(s);
    return parts.length === 1 && typeof parts[0] === 'number';
  };

  const renderInline = (nodes) =>
    nodes.flatMap((n) => {
      switch (n.type) {
        case 'text':
          // 改行は段落の中の改行として残す
          return n.text
            .split('\n')
            .flatMap((line, i) => [...(i ? [el(d, 'br', {})] : []), ...marks(line)]);
        case 'code':
          // 引用だけを `…` で囲んだもの（AI がよく書く）は、ボタンだけにする
          if (onlyMark(n.text)) return marks(n.text);
          return [el(d, 'code', { class: 'md-code' }, marks(n.text))];
        case 'strong':
          return [el(d, 'strong', {}, renderInline(n.children))];
        case 'em':
          return [el(d, 'em', {}, renderInline(n.children))];
        case 'link': {
          // リンク先は開かせない。文字として見せ、先はツールチップに出す
          const a = el(d, 'span', { class: 'md-link' }, renderInline(n.children));
          a.title = n.url;
          return [a];
        }
        default:
          return [];
      }
    });
  const inline = (src) => renderInline(parseInline(src));

  const block = (b) => {
    switch (b.type) {
      case 'heading':
        return el(d, 'div', { class: `md-h md-h${b.level}` }, inline(b.text));
      case 'para':
        return el(d, 'p', { class: 'md-p' }, inline(b.text));
      case 'code': {
        const fig =
          diagram && DIAGRAM_LANGS.has(b.lang.toLowerCase()) ? diagram(b.lang, b.text) : null;
        if (fig) return fig;
        const pre = el(d, 'pre', { class: 'md-pre' }, [el(d, 'code', {}, marks(b.text, true))]);
        if (b.lang) pre.dataset.lang = b.lang;
        return pre;
      }
      case 'hr':
        return el(d, 'hr', { class: 'md-hr' });
      case 'quote':
        return el(d, 'blockquote', { class: 'md-quote' }, b.blocks.map(block));
      case 'list': {
        const list = el(
          d,
          b.ordered ? 'ol' : 'ul',
          { class: 'md-list' },
          b.items.map((it) => el(d, 'li', {}, [...inline(it.text), ...it.children.map(block)])),
        );
        if (b.ordered && b.start !== 1) list.setAttribute('start', String(b.start));
        return list;
      }
      case 'table':
        return el(d, 'div', { class: 'md-table-wrap' }, [
          el(d, 'table', { class: 'md-table' }, [
            el(d, 'thead', {}, [
              el(
                d,
                'tr',
                {},
                b.header.map((h) => el(d, 'th', {}, inline(h))),
              ),
            ]),
            el(
              d,
              'tbody',
              {},
              b.rows.map((r) =>
                el(
                  d,
                  'tr',
                  {},
                  r.map((c) => el(d, 'td', {}, inline(c))),
                ),
              ),
            ),
          ]),
        ]);
      default:
        return d.createTextNode('');
    }
  };

  return parseMarkdown(text).map(block);
}
