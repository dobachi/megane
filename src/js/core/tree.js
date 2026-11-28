// tree.js — list_files のパス一覧からファイルツリーを作り、表示する行に平らにする（FR-01）。

/**
 * @param {Array<{path: string, lang: string|null}>} files
 * @returns {{dirs: Map<string, object>, files: Array<object>}} ルートのノード
 */
export function buildTree(files) {
  const root = { name: '', path: '', dirs: new Map(), files: [] };
  for (const f of files) {
    const parts = f.path.split('/');
    let node = root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const name = parts[i];
      if (!node.dirs.has(name)) {
        node.dirs.set(name, {
          name,
          path: parts.slice(0, i + 1).join('/'),
          dirs: new Map(),
          files: [],
        });
      }
      node = node.dirs.get(name);
    }
    node.files.push({ name: parts[parts.length - 1], path: f.path, lang: f.lang });
  }
  return root;
}

/**
 * 表示する行に平らにする。フォルダが先、名前順。閉じたフォルダの中身は出さない。
 * @param {object} root buildTree の結果
 * @param {Set<string>} expanded 開いているフォルダのパス
 */
export function flattenTree(root, expanded) {
  const rows = [];
  const walk = (node, depth) => {
    const dirs = [...node.dirs.values()].sort((a, b) => a.name.localeCompare(b.name));
    for (const d of dirs) {
      const open = expanded.has(d.path);
      rows.push({ kind: 'dir', name: d.name, path: d.path, depth, expanded: open });
      if (open) walk(d, depth + 1);
    }
    const files = [...node.files].sort((a, b) => a.name.localeCompare(b.name));
    for (const f of files)
      rows.push({ kind: 'file', name: f.name, path: f.path, lang: f.lang, depth });
  };
  walk(root, 0);
  return rows;
}

/** パスを含むフォルダをすべて開いた集合を返す（ファイルを開いたときにツリーで見せる）。 */
export function expandTo(expanded, filePath) {
  const next = new Set(expanded);
  const parts = filePath.split('/');
  for (let i = 1; i < parts.length; i += 1) next.add(parts.slice(0, i).join('/'));
  return next;
}
