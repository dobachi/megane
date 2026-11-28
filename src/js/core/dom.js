// dom.js — 不信データを画面に描くための小さな部品（NFR-16, D-26）。
//
// コード・ファイル名・AI の回答はリポジトリや外部から来る不信データなので、HTML として解釈させない。
// ここでは要素を組み立て、文字は必ず textContent で入れる。

/**
 * 要素を作る。子は文字列なら文字として、要素ならそのまま入れる。
 * @param {Document} doc
 * @param {string} tag
 * @param {{class?: string}} [attrs]
 * @param {Array<string | Node>} [children]
 */
export function el(doc, tag, attrs = {}, children = []) {
  const node = doc.createElement(tag);
  if (attrs.class) node.className = attrs.class;
  for (const child of children) {
    node.append(typeof child === 'string' ? doc.createTextNode(child) : child);
  }
  return node;
}

/**
 * list_files の結果を一覧の項目にする。
 * @param {Document} doc
 * @param {{path: string, lang: string | null}} item
 */
export function fileItem(doc, item) {
  return el(doc, 'li', {}, [
    el(doc, 'span', { class: 'lang' }, [item.lang ?? '']),
    el(doc, 'span', {}, [String(item.path)]),
  ]);
}
