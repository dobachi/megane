import { describe, it, expect } from 'vitest';
import {
  resolveTheme,
  nextTheme,
  loadTheme,
  storeTheme,
  applyTheme,
  THEME_KEY,
} from '../core/theme.js';
import { createHistory } from '../core/navhistory.js';
import { buildTree, flattenTree, expandTo } from '../core/tree.js';
import { graphToRows, precisionLabel, locationText, hierarchyNote } from '../core/hierarchy.js';

function memoryStorage(initial = {}) {
  const m = new Map(Object.entries(initial));
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), m };
}

describe('theme', () => {
  it('system は OS に従い、明示の指定はそれを使う', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
  });
  it('切り替えは system → dark → light → system', () => {
    expect(nextTheme('system')).toBe('dark');
    expect(nextTheme('dark')).toBe('light');
    expect(nextTheme('light')).toBe('system');
    expect(nextTheme('bogus')).toBe('system');
  });
  it('保存と読み込み。不正値や例外は system に倒す', () => {
    const s = memoryStorage();
    storeTheme('dark', s);
    expect(s.m.get(THEME_KEY)).toBe('dark');
    expect(loadTheme(s)).toBe('dark');
    expect(loadTheme(memoryStorage({ [THEME_KEY]: 'neon' }))).toBe('system');
    const broken = {
      getItem: () => {
        throw new Error('x');
      },
      setItem: () => {
        throw new Error('x');
      },
    };
    expect(loadTheme(broken)).toBe('system');
    expect(() => storeTheme('dark', broken)).not.toThrow();
  });
  it('system ではルートの属性を外す', () => {
    const el = document.createElement('html');
    applyTheme('dark', el);
    expect(el.dataset.theme).toBe('dark');
    applyTheme('system', el);
    expect(el.dataset.theme).toBeUndefined();
  });
});

describe('navhistory', () => {
  const at = (line) => ({ path: 'a.py', line, col: 1 });
  it('戻る・進む、新しい移動で進む側を捨てる', () => {
    const h = createHistory();
    h.push(at(1));
    h.push(at(2));
    h.push(at(3));
    expect(h.back()).toEqual(at(2));
    expect(h.back()).toEqual(at(1));
    expect(h.back()).toBeNull();
    expect(h.forward()).toEqual(at(2));
    h.push(at(9));
    expect(h.canForward()).toBe(false);
    expect(h.back()).toEqual(at(2));
  });
  it('同じ位置の連続はまとめ、上限を超えたら古いものを捨てる', () => {
    const h = createHistory(2);
    h.push(at(1));
    h.push(at(1));
    expect(h.canBack()).toBe(false);
    h.push(at(2));
    h.push(at(3));
    expect(h.back()).toEqual(at(2));
    expect(h.back()).toBeNull();
  });
});

describe('navhistory: 跳ぶ前の位置', () => {
  const A = (line) => ({ path: 'a.py', line, col: 1 });
  const B = (line) => ({ path: 'b.py', line, col: 1 });

  it('g d などで跳ぶと、跳ぶ前の行に戻れる', () => {
    const h = createHistory();
    h.push(A(1)); // a.py を開いた
    h.jump(A(50), B(10)); // a.py の 50 行目から b.py へ
    expect(h.back()).toEqual(A(50));
    expect(h.back()).toBeNull();
    expect(h.forward()).toEqual(B(10));
  });

  it('別のファイルから跳ぶときは、跳ぶ前の位置を足す', () => {
    const h = createHistory();
    h.push(A(1));
    h.jump(B(5), A(9));
    expect(h.back()).toEqual(B(5));
    expect(h.back()).toEqual(A(1));
  });

  it('戻るときに今の位置を覚え、進むで帰ってこられる', () => {
    const h = createHistory();
    h.jump(A(3), B(10));
    expect(h.back(B(30))).toEqual(A(3));
    expect(h.forward(A(7))).toEqual(B(30));
    expect(h.back()).toEqual(A(7));
  });

  it('移動できなかったら取り消す', () => {
    const h = createHistory();
    h.jump(A(3), B(10));
    h.back();
    h.undo('back');
    expect(h.current()).toEqual(B(10));
    h.back();
    h.forward();
    h.undo('forward');
    expect(h.current()).toEqual(A(3));
  });
});

describe('tree', () => {
  const files = [
    { path: 'src/b.py', lang: 'python' },
    { path: 'README.md', lang: null },
    { path: 'src/a/x.rs', lang: 'rust' },
    { path: 'src/a.py', lang: 'python' },
  ];
  it('フォルダが先・名前順で、閉じたフォルダの中身は出さない', () => {
    const rows = flattenTree(buildTree(files), new Set());
    expect(rows.map((r) => r.name)).toEqual(['src', 'README.md']);
    const open = flattenTree(buildTree(files), new Set(['src']));
    expect(open.map((r) => `${r.depth}:${r.name}`)).toEqual([
      '0:src',
      '1:a',
      '1:a.py',
      '1:b.py',
      '0:README.md',
    ]);
  });
  it('expandTo はファイルまでのフォルダを開く', () => {
    const e = expandTo(new Set(), 'src/a/x.rs');
    expect([...e].sort()).toEqual(['src', 'src/a']);
    const rows = flattenTree(buildTree(files), e);
    expect(rows.find((r) => r.name === 'x.rs').depth).toBe(2);
  });
});

describe('hierarchy', () => {
  const node = (id, name, line) => ({
    id,
    name,
    kind: 'function',
    path: id.split('#')[0],
    name_range: { start: { line, col: 1 } },
  });
  const graph = {
    root: 'a.py#1:1',
    nodes: [
      node('a.py#1:1', 'target', 1),
      node('b.py#3:1', 'caller', 3),
      node('c.py#5:1', 'top', 5),
      { id: 'unresolved:x', name: 'x', kind: 'unresolved' },
    ],
    edges: [
      {
        from: 'b.py#3:1',
        to: 'a.py#1:1',
        precision: 'syntactic',
        confidence: 0.9,
        reason: 'name_match',
      },
      { from: 'c.py#5:1', to: 'b.py#3:1', precision: 'semantic', confidence: 1 },
      { from: 'a.py#1:1', to: 'a.py#1:1', precision: 'syntactic', confidence: 0.95 },
    ],
  };
  it('incoming は辺の出発点を子にし、精度の印を付ける', () => {
    const rows = graphToRows(graph, 'incoming');
    expect(rows.map((r) => `${r.depth}:${r.name}:${r.badge}`)).toEqual([
      '0:target:',
      '1:caller:構文推定 90%',
      '2:top:意味解析',
      '1:target:構文推定 95%',
    ]);
    expect(rows[3].cycle).toBe(true);
    expect(rows[1].location).toBe('b.py:3');
  });
  it('outgoing は辺の行き先を子にする', () => {
    const rows = graphToRows(graph, 'outgoing');
    expect(rows.map((r) => r.name)).toEqual(['target', 'target']);
  });
  it('根が無ければ空、unresolved は位置を持たない', () => {
    expect(graphToRows({ root: null, nodes: [], edges: [] }, 'incoming')).toEqual([]);
    expect(locationText({ id: 'unresolved:x', name: 'x' })).toBe('');
    expect(precisionLabel(null)).toBe('');
  });
  it('行数の上限で打ち切る', () => {
    expect(graphToRows(graph, 'incoming', 2)).toHaveLength(2);
  });
  it('呼び出し元は、関数の頭ではなく呼んでいる行へ跳ぶ。複数あれば行ごとに並べる', () => {
    const site = (line, col) => ({ path: 'b.py', range: { start: { line, col } } });
    const g = {
      root: 'a.py#1:1',
      nodes: [node('a.py#1:1', 'target', 1), node('b.py#3:1', 'caller', 3)],
      edges: [
        {
          from: 'b.py#3:1',
          to: 'a.py#1:1',
          precision: 'syntactic',
          confidence: 0.9,
          sites: [site(7, 5), site(12, 9)],
        },
      ],
    };
    const rows = graphToRows(g, 'incoming');
    expect(rows.map((r) => `${r.depth}:${r.name}:${r.location}`)).toEqual([
      '0:target:a.py:1',
      '1:caller（2 箇所）:b.py:7',
      '2:↳ 行 7:b.py:7',
      '2:↳ 行 12:b.py:12',
    ]);
    expect(rows[1]).toMatchObject({ path: 'b.py', line: 7, col: 5 });
    expect(rows[3]).toMatchObject({ path: 'b.py', line: 12, col: 9, kind: 'site' });
    // 1か所だけなら行は足さず、その行へ跳ぶ
    g.edges[0].sites = [site(7, 5)];
    const one = graphToRows(g, 'incoming');
    expect(one.map((r) => r.name)).toEqual(['target', 'caller']);
    expect(one[1]).toMatchObject({ line: 7, col: 5, location: 'b.py:7' });
    // 呼び出し先は、今までどおり定義へ跳ぶ
    const out = graphToRows({ ...g, root: 'b.py#3:1', edges: [{ ...g.edges[0] }] }, 'outgoing');
    expect(out[1]).toMatchObject({ name: 'target', line: 1, location: 'a.py:1' });
  });
});

describe('hierarchyNote', () => {
  it('起点だけのときは「見つからなかった」と書く（S-3）', () => {
    expect(hierarchyNote({ rows: 1, direction: 'supertypes' })).toMatch(/^親型は見つからなかった/);
    expect(hierarchyNote({ rows: 0, direction: 'subtypes' })).toMatch(/^子型は見つからなかった/);
    expect(hierarchyNote({ rows: 1, direction: 'outgoing', droppedOutside: true })).toContain(
      '省いている',
    );
  });
  it('結果があるときは件数と省略を書く', () => {
    const n = hierarchyNote({ rows: 5, direction: 'incoming', omitted: 3 });
    expect(n).toMatch(/^5 件/);
    expect(n).toContain('上限で省略 3 件');
    expect(n).not.toContain('見つからなかった');
  });
});
