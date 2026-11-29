// hierarchy.js — 階層の道具が返すグラフ（ノードと辺）を、ツリー表示の行にする（FR-06, FR-07, C-06）。
//
// incoming / subtypes は「根へ向かう辺」の出発点を子とし、outgoing / supertypes は辺の行き先を子とする。
// 再帰や合流は同じノードが何度も出るので、祖先に同じノードがあれば「循環」として止める。

const TOWARD_ROOT = new Set(['incoming', 'subtypes']);

/** 位置の表示（path:行）。unresolved は位置を持たない。 */
export function locationText(node) {
  if (!node?.path || !node?.name_range) return '';
  return `${node.path}:${node.name_range.start.line}`;
}

/** 精度の印の文言。意味解析なら '意味解析'、構文推定なら確信度つき。 */
export function precisionLabel(edge) {
  if (!edge) return '';
  if (edge.precision === 'semantic') return '意味解析';
  const pct = Math.round((edge.confidence ?? 0) * 100);
  return `構文推定 ${pct}%`;
}

/** 辺が持つ「呼んでいる場所」を {path, line, col} に（壊れたものは除く）。 */
function sitesOf(edge) {
  return (edge?.sites ?? [])
    .filter((x) => x?.path && x?.range?.start)
    .map((x) => ({ path: x.path, line: x.range.start.line, col: x.range.start.col }));
}

/**
 * 呼び出し元（incoming）の行は、関数の頭ではなく呼んでいる行へ跳ぶ。1つの関数の中で何度も呼んでいれば、
 * 「（N 箇所）」と添え、すぐ下にそれぞれの行を並べる。呼び出し先・型の階層は、定義へ跳ぶ。
 * @param {{root: string|null, nodes: object[], edges: object[]}} graph
 * @param {'incoming'|'outgoing'|'supertypes'|'subtypes'} direction
 * @param {number} [maxRows]
 */
export function graphToRows(graph, direction, maxRows = 500) {
  if (!graph?.root) return [];
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const toward = TOWARD_ROOT.has(direction);
  const children = new Map();
  for (const e of graph.edges) {
    const parent = toward ? e.to : e.from;
    const child = toward ? e.from : e.to;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push({ id: child, edge: e });
  }
  for (const list of children.values()) {
    list.sort((a, b) => (nodes.get(a.id)?.name ?? '').localeCompare(nodes.get(b.id)?.name ?? ''));
  }
  const rows = [];
  const walk = (id, edge, depth, ancestors, key) => {
    if (rows.length >= maxRows) return;
    const node = nodes.get(id) ?? { id, name: id, kind: 'unresolved' };
    const cycle = ancestors.has(id);
    const sites = direction === 'incoming' ? sitesOf(edge) : [];
    const at = sites[0] ?? {
      path: node.path ?? null,
      line: node.name_range?.start.line ?? null,
      col: node.name_range?.start.col ?? null,
    };
    rows.push({
      key,
      id,
      name: sites.length > 1 ? `${node.name}（${sites.length} 箇所）` : node.name,
      kind: node.kind,
      path: at.path,
      line: at.line,
      col: at.col,
      location: sites[0] ? `${at.path}:${at.line}` : locationText(node),
      depth,
      badge: precisionLabel(edge),
      confidence: edge?.confidence ?? null,
      reason: edge?.reason ?? null,
      cycle,
    });
    if (sites.length > 1) {
      for (const [i, x] of sites.entries()) {
        if (rows.length >= maxRows) return;
        rows.push({
          key: `${key}#${i}`,
          id,
          name: `↳ 行 ${x.line}`,
          kind: 'site',
          path: x.path,
          line: x.line,
          col: x.col,
          location: `${x.path}:${x.line}`,
          depth: depth + 1,
          badge: '',
          confidence: null,
          reason: null,
          cycle: false,
        });
      }
    }
    if (cycle) return;
    const next = new Set(ancestors).add(id);
    for (const c of children.get(id) ?? []) walk(c.id, c.edge, depth + 1, next, `${key}/${c.id}`);
  };
  walk(graph.root, null, 0, new Set(), graph.root);
  return rows;
}

const DIRECTION_LABEL = {
  incoming: '呼び出し元',
  outgoing: '呼び出し先',
  supertypes: '親型',
  subtypes: '子型',
};

/**
 * 階層の区画の下に出す説明。起点の1行しか無いときは「見つからなかった」と書く
 * （空の一覧と、まだ出していない状態とを見分けられるように。WALKTHROUGH S-3）。
 * @param {{rows: number, direction: string, droppedOutside?: boolean, omitted?: number}} o
 */
export function hierarchyNote({ rows, direction, droppedOutside = false, omitted = 0 }) {
  const label = DIRECTION_LABEL[direction] ?? '関係';
  if (rows <= 1) {
    return `${label}は見つからなかった。構文推定（同じ言語の名前の一致）で探した範囲での結果。${
      droppedOutside ? ' 定義がプロジェクトに無い呼び出しは省いている。' : ''
    }`;
  }
  return `${rows} 件 · 構文推定は名前の一致によるもので、確信度は目安。${
    droppedOutside ? ' 定義がプロジェクトに無い呼び出しは省いた。' : ''
  }${omitted ? ` 上限で省略 ${omitted} 件。` : ''}`;
}
