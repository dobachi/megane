// svgsafe.js — 図のエンジン（Mermaid）が作った SVG を、画面に入れる前に無害にする。
//
// AI の回答は信頼できない入力なので、エンジンを最も厳しい設定で動かしたうえで、出てきた SVG もここで洗う。
// 文字列を HTML として解釈せず、SVG として解析した木を辿って、許さないものを取り除く。
// （CSP の script-src 'self' も、インラインのスクリプトとイベント属性を止める。ここはその手前の層）

/** 中身ごと取り除く要素（小文字）。 */
const DROP = new Set([
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'audio',
  'video',
  'image',
  'animate',
  'animatemotion',
  'animatetransform',
  'set',
  'handler',
  'listener',
]);

/** 属性の値に現れたら取り除く（外への参照・スクリプト）。 */
const BAD_URL = /^\s*(javascript|vbscript|data|https?|file|ftp):|^\s*\/\//i;

function cleanStyle(text) {
  // url(...) は文書の中の参照（#id）だけを許す。@import は外を読むので消す
  return text
    .replace(/@import[^;]*;?/gi, '')
    .replace(/url\(\s*(['"]?)(?!#)[^)]*\1\s*\)/gi, 'none')
    .replace(/expression\s*\(/gi, '');
}

function cleanElement(el) {
  for (const attr of [...el.attributes]) {
    const name = attr.name.toLowerCase();
    const value = attr.value;
    if (name.startsWith('on')) {
      el.removeAttribute(attr.name);
    } else if (name === 'href' || name === 'xlink:href' || name === 'src' || name === 'action') {
      // 文書の中の参照（#id）だけを残す
      if (!value.trim().startsWith('#')) el.removeAttribute(attr.name);
    } else if (name === 'style') {
      el.setAttribute('style', cleanStyle(value));
    } else if (BAD_URL.test(value) && /url|href|src/i.test(name)) {
      el.removeAttribute(attr.name);
    }
  }
  if (el.localName?.toLowerCase() === 'style') el.textContent = cleanStyle(el.textContent ?? '');
}

/**
 * SVG の文字列を、無害にした SVG 要素（doc に属する）にする。SVG でなければ null。
 * @param {string} svgText
 * @param {Document} doc
 * @returns {SVGSVGElement|null}
 */
export function sanitizeSvg(svgText, doc) {
  const parsed = new DOMParser().parseFromString(String(svgText ?? ''), 'image/svg+xml');
  const root = parsed.documentElement;
  if (!root || root.localName !== 'svg' || parsed.getElementsByTagName('parsererror').length)
    return null;
  const walk = (el) => {
    for (const child of [...el.children]) {
      if (DROP.has(child.localName.toLowerCase())) child.remove();
      else walk(child);
    }
    cleanElement(el);
  };
  walk(root);
  return doc.importNode(root, true);
}
