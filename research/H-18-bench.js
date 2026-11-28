const dagre = require(process.argv[2]);
function rng(seed){ return () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648; }
function graph(n, seed){
  const r = rng(seed), edges = new Set();
  for (let i = 1; i < n; i++) edges.add(`${Math.floor(r()*i)}>${i}`);          // tree-like call structure
  for (let k = 0; k < n; k++) { const a = Math.floor(r()*n), b = Math.floor(r()*n); edges.add(`${a}>${b}`); } // extra calls incl. back edges (cycles)
  for (let k = 0; k < n/20; k++) { const a = Math.floor(r()*n); edges.add(`${a}>${a}`); }                    // self recursion
  return [...edges].map(e => e.split(">").map(Number));
}
function run(n, seed, acyclicer){
  const g = new dagre.graphlib.Graph({ multigraph: false });
  g.setGraph(acyclicer ? { rankdir: "TB", acyclicer } : { rankdir: "TB" });
  g.setDefaultEdgeLabel(() => ({}));
  for (let i = 0; i < n; i++) g.setNode(String(i), { width: 140, height: 36 });
  const es = graph(n, seed); let back = 0;
  for (const [a, b] of es) { if (b <= a) back++; g.setEdge(String(a), String(b)); }
  const t0 = process.hrtime.bigint(); dagre.layout(g); const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const ok = g.nodes().every(v => Number.isFinite(g.node(v).x) && Number.isFinite(g.node(v).y));
  return { ms, edges: es.length, back, ok };
}
for (const acyc of [undefined, "greedy"]) for (const n of [100, 200, 500, 1000]) {
  const rs = [1, 2, 3].map(s => run(n, s * 7919 + n, acyc));
  const ms = rs.map(r => r.ms).sort((a, b) => a - b);
  console.log(`acyclicer=${acyc || "default"} nodes=${n} edges≈${rs[0].edges} back/self≈${rs[0].back} median=${ms[1].toFixed(1)}ms max=${ms[2].toFixed(1)}ms allPositioned=${rs.every(r => r.ok)}`);
}
