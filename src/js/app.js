// app.js — 画面の組み立て。ロジックは core/ の純粋なモジュールに置き、ここは配線だけにする。
// 画面に描く文字はすべて el()（textContent）を通す（NFR-16）。

import { callTool } from './core/tools.js';
import { el } from './core/dom.js';
import {
  normalizeKey,
  resolveKey,
  keyGuide,
  helpSections,
  modeFor,
  isModifierOnly,
} from './core/keymap.js';
import { loadTheme, storeTheme, nextTheme, applyTheme, themeLabel } from './core/theme.js';
import { createHistory } from './core/navhistory.js';
import { buildTree, flattenTree, expandTo } from './core/tree.js';
import { graphToRows, hierarchyNote } from './core/hierarchy.js';
import { createEditor } from './features/editor.js';
import { createChat } from './features/chat.js';
import { openSettings } from './features/settings.js';
import { createPins } from './features/pins.js';
import { openHandoff } from './features/handoff.js';
import { openSendLog } from './features/sendlog.js';
import { matchFiles } from './core/fuzzy.js';
import { checkUpdate } from './features/update.js';
import { loadSession, storeSession, restorablePath } from './core/session.js';
import { pinRange } from './core/pinview.js';
import { highlightLang } from './core/langs.js';
import { move, feedCount, MOTIONS } from './core/motions.js';
import {
  loadCursor,
  storeCursor,
  cursorLabel,
  loadZoom,
  storeZoom,
  stepZoom,
  zoomLabel,
} from './core/prefs.js';

const $ = (id) => document.getElementById(id);
const KEYGUIDE_KEY = 'megane.keyguide';

const state = {
  invoke: null,
  files: [],
  tree: null,
  expanded: new Set(),
  path: null,
  mode: 'read',
  pending: null,
  theme: 'system',
  keyguide: true,
  cursor: 'standard',
  zoom: 1,
  count: '',
  goal: null,
  history: createHistory(),
  panel: { kind: 'hierarchy', direction: 'incoming' },
  discardArmed: null,
  root: null,
  pane: 'analysis',
  /** 外での変更の自動反映: プロジェクトと開いているファイルの指紋 */
  stamp: null,
  openStamp: null,
  switchArmed: null,
};
let editor = null;

async function refreshProject() {
  const info = await state.invoke('project_info').catch(() => null);
  const git = info?.git;
  const head = git
    ? ` · ${git.branch ?? '(detached)'}@${(git.commit ?? 'コミットなし').slice(0, 7)}`
    : '';
  state.root = info?.root ?? null;
  $('project').textContent = info?.root
    ? `${info.root}${head}`
    : '（プロジェクト未選択。クリックか Ctrl+O で開く）';
  state.trusted = Boolean(info?.trusted);
  const badge = $('trust');
  badge.textContent = state.trusted ? '信頼済み' : '未信頼 · 構文解析のみ';
  badge.classList.toggle('ok', state.trusted);
  badge.title = state.trusted
    ? '言語サーバによる意味解析は M-3 から使える。いまは構文解析で動いている'
    : 'クリックすると、このプロジェクトを信頼する（確認のダイアログが出る）';
}

function status(text, isError = false) {
  const s = $('status');
  s.replaceChildren(el(document, 'span', {}, [text]));
  s.classList.toggle('error', isError);
}

async function tool(name, input) {
  const res = await callTool(state.invoke, name, input);
  if (!res.ok) status(`${name}: ${res.error.code} — ${res.error.message}`, true);
  return res;
}

// ---- ファイルツリーとアウトライン ----

function renderTree() {
  const rows = flattenTree(state.tree, state.expanded);
  const list = $('files');
  list.replaceChildren(
    ...rows.map((r) => {
      const li = el(document, 'li', { class: r.path === state.path ? 'sel' : '' }, [
        el(document, 'span', { class: 'tag' }, [
          r.kind === 'dir' ? (r.expanded ? '▾' : '▸') : tagOf(r.lang),
        ]),
        r.name,
      ]);
      li.style.paddingLeft = `${8 + r.depth * 14}px`;
      li.addEventListener('click', () => {
        if (r.kind === 'dir') {
          if (state.expanded.has(r.path)) state.expanded.delete(r.path);
          else state.expanded.add(r.path);
          renderTree();
        } else {
          openLocation({ path: r.path, line: 1, col: 1 });
        }
      });
      return li;
    }),
  );
}

function tagOf(lang) {
  return (
    {
      python: 'py',
      java: 'jv',
      c: 'c',
      cpp: 'c++',
      rust: 'rs',
      javascript: 'js',
      typescript: 'ts',
      tsx: 'tsx',
    }[lang] ?? ''
  );
}

async function renderOutline() {
  const list = $('outline');
  list.replaceChildren();
  if (!state.path) return;
  const res = await callTool(state.invoke, 'get_outline', { path: state.path });
  if (!res.ok) return; // 対象外の言語ならアウトラインは出さない
  list.replaceChildren(
    ...res.value.items.map((s) => {
      const li = el(document, 'li', {}, [
        el(document, 'span', { class: 'kind' }, [s.kind]),
        s.name,
      ]);
      li.style.paddingLeft = `${8 + s.depth * 14}px`;
      li.addEventListener('click', () =>
        openLocation({
          path: state.path,
          line: s.name_range.start.line,
          col: s.name_range.start.col,
        }),
      );
      return li;
    }),
  );
}

// ---- ファイルを開く・移動 ----

/** 位置を開く。移動できたら true。record のときは、跳ぶ前の位置と跳んだ先を履歴に残す。 */
async function openLocation(loc, { record = true } = {}) {
  const from = here();
  if (loc.path !== state.path) {
    // 未保存の変更があるときは、1回目は止めて知らせ、同じ移動をもう一度したら破棄して進む
    if (editor.isDirty() && state.discardArmed !== loc.path) {
      state.discardArmed = loc.path;
      status(`${state.path} の変更を保存していない。もう一度開くと変更を破棄する`, true);
      return false;
    }
    state.discardArmed = null;
    let opened;
    try {
      opened = await state.invoke('open_file', { path: loc.path });
    } catch (err) {
      status(`開けない: ${err?.message ?? err}`, true);
      return false;
    }
    editor.open(opened.text, highlightLang(loc.path) ?? opened.lang);
    state.path = loc.path;
    state.openStamp = opened.stamp ?? null;
    $('file-name').textContent = loc.path;
    state.expanded = expandTo(state.expanded, loc.path);
    renderTree();
    renderOutline();
  }
  editor.goto(loc.line ?? 1, loc.col ?? 1);
  if (record) state.history.jump(from, { path: loc.path, line: loc.line ?? 1, col: loc.col ?? 1 });
  renderNavButtons();
  return true;
}

function renderNavButtons() {
  $('nav-back').disabled = !state.history.canBack();
  $('nav-forward').disabled = !state.history.canForward();
}

async function navigate(direction) {
  const at = here();
  const loc = direction === 'back' ? state.history.back(at) : state.history.forward(at);
  if (!loc)
    return status(direction === 'back' ? 'これより前の履歴は無い' : 'これより先の履歴は無い');
  const ok = await openLocation(loc, { record: false });
  if (!ok) state.history.undo(direction);
  renderNavButtons();
}

// ---- 右の区画（解析 / AI と相談） ----

let chat = null;

let pins = null;

function ensurePins() {
  if (!pins)
    pins = createPins({
      root: $('pins'),
      invoke: state.invoke,
      openLocation: (loc) => openLocation(loc),
      status,
    });
  return pins;
}

function showPane(which) {
  state.pane = which;
  saveSessionSoon();
  for (const name of ['analysis', 'pins', 'chat']) {
    $(name).hidden = which !== name;
    $(`tab-${name}`).classList.toggle('on', which === name);
  }
  if (which === 'pins') ensurePins().refresh();
  if (which === 'chat' && !chat) {
    chat = createChat({
      root: $('chat'),
      invoke: state.invoke,
      listen: (name, fn) => window.__TAURI__?.event?.listen(name, fn),
      openLocation: (loc) => openLocation(loc),
      editorContext,
      status,
      addPin: (path, start, end) => {
        showPane('pins');
        ensurePins().add(path, start, end);
      },
      openHandoff: showHandoff,
      openSendLog: showSendLog,
    });
  }
}

/** 今の行（選択があれば選択の行）をピンにする。 */
function pinHere() {
  const at = here();
  if (!at) return status('ファイルを開いてからピンにする', true);
  const r = pinRange(at, editor.selection());
  showPane('pins');
  ensurePins().add(at.path, r.start, r.end);
}

function showSendLog() {
  openSendLog({ invoke: state.invoke, status });
}

function showHandoff() {
  const at = here();
  openHandoff({
    invoke: state.invoke,
    target: at ? { path: at.path, line: at.line, col: at.col } : null,
    status,
  });
}

/** AI に添える文脈（FR-39）。ファイルを開いていなければ添えない。 */
function editorContext() {
  const at = here();
  if (!at) return null;
  const sel = editor.selection();
  return {
    path: at.path,
    line: at.line,
    col: at.col,
    selection: sel?.text ?? null,
    selection_start_line: sel?.startLine ?? null,
  };
}

function here() {
  if (!state.path) return null;
  return { path: state.path, ...editor.cursor() };
}

// ---- 右パネル（階層・参照・定義の候補） ----

const DIR_LABEL = {
  incoming: '呼び出し元',
  outgoing: '呼び出し先',
  supertypes: '親型',
  subtypes: '子型',
};

function setDirButtons(direction) {
  for (const b of document.querySelectorAll('.dir-buttons button')) {
    b.classList.toggle('on', b.dataset.dir === direction);
  }
}

function panelRows(rows, note) {
  showPane('analysis');
  $('panel-list').replaceChildren(...rows);
  $('panel-note').textContent = note ?? '';
}

/** パスを末尾2階層に縮める（右パネルは狭いので）。全体はツールチップに出す。 */
function shortLoc(loc) {
  const parts = loc.split('/');
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : loc;
}

function rowItem({ name, loc, badge, sem, ctx, depth = 0, onClick, cls = '' }) {
  const children = [el(document, 'span', { class: 'name' }, [name])];
  if (loc) children.push(el(document, 'span', { class: 'loc' }, [shortLoc(loc)]));
  if (ctx) children.push(el(document, 'span', { class: 'ctx' }, [ctx]));
  if (badge) children.push(el(document, 'span', { class: sem ? 'badge sem' : 'badge' }, [badge]));
  const li = el(document, 'li', cls ? { class: cls } : {}, children);
  li.style.paddingLeft = `${8 + depth * 16}px`;
  if (loc) li.title = loc;
  if (onClick) li.addEventListener('click', onClick);
  return li;
}

async function showHierarchy(direction) {
  const at = here();
  if (!at) return status('先にファイルを開く', true);
  const call =
    direction === 'incoming' || direction === 'outgoing' ? 'call_hierarchy' : 'type_hierarchy';
  // 呼び出し先は、プロジェクトに定義が無い呼び出し（標準ライブラリなど、確信度 0.3）を既定で省く
  const minConfidence = direction === 'outgoing' ? 0.35 : 0;
  const res = await tool(call, { ...at, direction, depth: 3, min_confidence: minConfidence });
  if (!res.ok) return;
  state.panel = { kind: 'hierarchy', direction };
  setDirButtons(direction);
  $('panel-title').textContent = DIR_LABEL[direction];
  const g = res.value;
  if (!g.root) {
    $('panel-sub').textContent = '候補から選ぶ';
    return panelRows(
      (g.candidates ?? []).map((c) =>
        rowItem({
          name: c.name,
          loc: `${c.path}:${c.name_range.start.line}`,
          onClick: () =>
            openLocation({
              path: c.path,
              line: c.name_range.start.line,
              col: c.name_range.start.col,
            }),
        }),
      ),
      g.candidates?.length
        ? '名前が同じ定義が複数ある。起点を選んでから、もう一度開く'
        : 'カーソル位置に関数・型が見つからない',
    );
  }
  const rows = graphToRows(g, direction);
  $('panel-sub').textContent = rows[0]?.name ?? '';
  panelRows(
    rows.map((r) =>
      rowItem({
        name: r.cycle ? `${r.name}（循環）` : r.name,
        loc: r.location,
        badge: r.badge,
        sem: r.badge === '意味解析',
        depth: r.depth,
        cls: r.kind === 'site' ? 'site' : '',
        onClick: r.path ? () => openLocation({ path: r.path, line: r.line, col: r.col }) : null,
      }),
    ),
    hierarchyNote({
      // 呼んでいる場所の行（↳ 行 N）は数えない
      rows: rows.filter((r) => r.kind !== 'site').length,
      direction,
      droppedOutside: minConfidence > 0,
      omitted: g.omitted ?? 0,
    }),
  );
}

async function showReferences() {
  const at = here();
  if (!at) return;
  const res = await tool('find_references', at);
  if (!res.ok) return;
  state.panel = { kind: 'references' };
  setDirButtons(null);
  $('panel-title').textContent = '参照';
  $('panel-sub').textContent = res.value.name ?? '';
  panelRows(
    res.value.items.map((r) =>
      rowItem({
        name: `${r.path}:${r.range.start.line}`,
        ctx: r.context,
        onClick: () =>
          openLocation({ path: r.path, line: r.range.start.line, col: r.range.start.col }),
      }),
    ),
    `${res.value.total} 件 · 構文推定（名前の一致）`,
  );
}

async function gotoDefinition() {
  const at = here();
  if (!at) return;
  const res = await tool('goto_definition', at);
  if (!res.ok) return;
  const items = res.value.items;
  if (items.length === 0) return status('定義が見つからない');
  if (items.length === 1) {
    const d = items[0];
    return openLocation({
      path: d.path,
      line: d.name_range.start.line,
      col: d.name_range.start.col,
    });
  }
  state.panel = { kind: 'definitions' };
  setDirButtons(null);
  $('panel-title').textContent = '定義の候補';
  $('panel-sub').textContent = items[0].name;
  panelRows(
    items.map((d) =>
      rowItem({
        name: d.name,
        loc: `${d.path}:${d.name_range.start.line}`,
        badge: `構文推定 ${Math.round(d.confidence * 100)}%`,
        onClick: () =>
          openLocation({
            path: d.path,
            line: d.name_range.start.line,
            col: d.name_range.start.col,
          }),
      }),
    ),
    '同じ名前の定義が複数ある（構文推定）',
  );
}

// ---- 検索・ヘルプの重ね表示 ----

let overlayOnInput = null;
let overlayItems = [];
let overlayIndex = 0;

function openOverlay(title, onInput, initialItems = []) {
  $('overlay-title').textContent = title;
  const input = $('overlay-input');
  input.hidden = !onInput;
  input.value = '';
  overlayOnInput = onInput;
  setOverlayItems(initialItems);
  $('overlay').hidden = false;
  if (onInput) input.focus();
}

function closeOverlay() {
  $('overlay').hidden = true;
  overlayOnInput = null;
  editor.focus();
}

function setOverlayItems(items) {
  overlayItems = items;
  overlayIndex = 0;
  $('overlay-list').replaceChildren(
    ...items.map((it, i) => {
      const li = el(
        document,
        'li',
        { class: [it.section ? 'help-section' : '', i === 0 ? 'sel' : ''].join(' ') },
        it.parts,
      );
      if (it.onPick) li.addEventListener('click', () => (closeOverlay(), it.onPick()));
      return li;
    }),
  );
}

let searchTimer = null;
function symbolSearch() {
  openOverlay('シンボルを検索', (q) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(async () => {
      if (!q.trim()) return setOverlayItems([]);
      const res = await callTool(state.invoke, 'search_symbols', { query: q, limit: 50 });
      if (!res.ok) return;
      setOverlayItems(
        res.value.items.map((s) => ({
          parts: [
            el(document, 'span', { class: 'kind' }, [s.kind]),
            el(document, 'span', { class: 'name' }, [
              s.container ? `${s.container}.${s.name}` : s.name,
            ]),
            el(document, 'span', { class: 'loc' }, [` ${s.path}:${s.name_range.start.line}`]),
          ],
          onPick: () =>
            openLocation({
              path: s.path,
              line: s.name_range.start.line,
              col: s.name_range.start.col,
            }),
        })),
      );
    }, 120);
  });
}

function textSearch() {
  openOverlay('テキスト検索（正規表現）', (q) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(async () => {
      if (q.length < 2) return setOverlayItems([]);
      const res = await callTool(state.invoke, 'search_text', { pattern: q, limit: 200 });
      if (!res.ok) return setOverlayItems([{ parts: [res.error.message] }]);
      setOverlayItems(
        res.value.items.map((m) => ({
          parts: [
            el(document, 'span', { class: 'loc' }, [`${m.path}:${m.line} `]),
            el(document, 'span', { class: 'ctx' }, [m.text.trim()]),
          ],
          onPick: () => openLocation({ path: m.path, line: m.line, col: m.col }),
        })),
      );
    }, 200);
  });
}

function showHelp() {
  const items = helpSections().flatMap((s) => [
    { section: true, parts: [s.title] },
    ...s.items.map((i) => ({ parts: [el(document, 'kbd', {}, [i.key]), i.label] })),
  ]);
  openOverlay('キーの一覧', null, items);
}

// ---- キーガイド・モード・テーマ ----

function renderKeyGuide() {
  const bar = $('keyguide');
  const g = keyGuide({ mode: state.mode, pending: state.pending, cursor: state.cursor });
  if (state.count) g.title = `${state.count}${g.title ? ` ${g.title}` : ' 回'}`;
  // ガイドをオフにしていても、二打鍵の途中の続きは出す（Tana と同じ）
  bar.hidden = !state.keyguide && !state.pending;
  const parts = [];
  if (g.title) parts.push(el(document, 'span', { class: 'lead' }, [g.title]));
  for (const i of g.items)
    parts.push(el(document, 'span', {}, [el(document, 'kbd', {}, [i.key]), i.label]));
  bar.replaceChildren(...parts);
}

function setMode(mode) {
  state.mode = mode;
  editor.setReadOnly(mode !== 'edit');
  const m = $('mode');
  m.textContent = mode === 'edit' ? '編集' : '閲覧';
  m.classList.toggle('edit', mode === 'edit');
  renderKeyGuide();
}

function setCursorStyle(style) {
  state.cursor = style;
  storeCursor(style, localStorage);
  state.count = '';
  renderKeyGuide();
  status(`カーソル移動: ${cursorLabel(style)}`);
}

/** 文字の大きさ（画面全体の拡大率）。Rust 側で webview のズームを変える。 */
async function setZoom(z, { quiet = false } = {}) {
  try {
    await state.invoke('set_zoom', { scale: z });
  } catch (e) {
    return status(`文字の大きさを変えられない: ${e?.message ?? e}`, true);
  }
  state.zoom = z;
  storeZoom(z, localStorage);
  if (!quiet) status(`文字の大きさ: ${zoomLabel(z)}（Ctrl++ / Ctrl+- / Ctrl+0）`);
}

function setKeyguide(on) {
  state.keyguide = on;
  try {
    localStorage.setItem(KEYGUIDE_KEY, on ? 'on' : 'off');
  } catch {
    // 保存できなくても切り替えは効かせる
  }
  renderKeyGuide();
}

function showSettings() {
  openSettings({
    invoke: state.invoke,
    get: () => ({
      theme: state.theme,
      cursor: state.cursor,
      keyguide: state.keyguide,
      zoom: state.zoom,
    }),
    setTheme,
    setCursor: setCursorStyle,
    setZoom: (z) => setZoom(z),
    checkUpdate: () => checkUpdate({ invoke: state.invoke, status }),
    setKeyguide,
    status,
  });
}

/** Vim 風の移動（閲覧モード）。上下では狙いの列を保つ。 */
let moving = false;
function moveCursor(motion, count) {
  if (!state.path) return;
  const c = editor.cursor();
  const to = move(
    editor.lines(),
    { line: c.line, ch: c.col - 1, goal: state.goal ?? c.col - 1 },
    motion,
    { count, page: editor.pageLines() },
  );
  moving = true;
  editor.setCursor(to.line, to.ch);
  moving = false;
  state.goal = to.goal;
  // 大きな移動は「戻る」で戻れるように、元の位置と先の位置を履歴に積む
  if (['top', 'bottom', 'matchBracket'].includes(motion) && to.line !== c.line) {
    state.history.jump(
      { path: state.path, line: c.line, col: c.col },
      { path: state.path, line: to.line, col: to.ch + 1 },
    );
    renderNavButtons();
  }
}

function setTheme(mode) {
  state.theme = mode;
  applyTheme(mode, document.documentElement);
  storeTheme(mode, localStorage);
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    status(`コピーした: ${text}`);
  } catch {
    status('クリップボードに書けない', true);
  }
}

const ACTIONS = {
  'symbol:search': symbolSearch,
  'text:search': textSearch,
  'nav:back': () => navigate('back'),
  'nav:forward': () => navigate('forward'),
  'file:save': async () => {
    if (!state.path || !editor.isDirty()) return;
    try {
      await state.invoke('save_file', { path: state.path, text: editor.text() });
      editor.markSaved();
      // 自分で保存した変更を「外での変更」と取り違えない
      state.openStamp = await state.invoke('file_stamp', { path: state.path }).catch(() => null);
      $('mode').textContent = state.mode === 'edit' ? '編集' : '閲覧';
      status(`保存した: ${state.path}`);
      renderOutline();
    } catch (err) {
      status(`保存できない: ${err?.message ?? err}`, true);
    }
  },
  'mode:edit': () => {
    if (!state.path) return;
    setMode('edit');
    editor.focus(); // Ctrl+T などで跳んだ直後はフォーカスがエディタの外にあり、打った文字が入らない
  },
  'mode:read': () => setMode('read'),
  'help:open': showHelp,
  'ai:chat': () => {
    showPane('chat');
    chat?.focus();
  },
  'goto:definition': gotoDefinition,
  'goto:references': showReferences,
  'hier:incoming': () => showHierarchy('incoming'),
  'hier:outgoing': () => showHierarchy('outgoing'),
  'hier:supertypes': () => showHierarchy('supertypes'),
  'hier:subtypes': () => showHierarchy('subtypes'),
  'view:theme': () => {
    setTheme(nextTheme(state.theme));
    status(`テーマ: ${themeLabel(state.theme)}`);
  },
  'view:keyguide': () => setKeyguide(!state.keyguide),
  'view:settings': showSettings,
  'view:pins': () => showPane('pins'),
  'handoff:open': showHandoff,
  'sendlog:open': showSendLog,
  'file:open': fileOpen,
  'project:open': projectPicker,
  'zoom:in': () => setZoom(stepZoom(state.zoom, 1)),
  'zoom:out': () => setZoom(stepZoom(state.zoom, -1)),
  'zoom:reset': () => setZoom(stepZoom(state.zoom, 0)),
  'pin:add': pinHere,
  ...Object.fromEntries(MOTIONS.map((m) => [`move:${m}`, (count) => moveCursor(m, count)])),
  'copy:path': () => state.path && copy(state.path),
  'copy:location': () => {
    const at = here();
    if (at) copy(`${at.path}:${at.line}`);
  },
};

function onKeyDown(ev) {
  if (!$('overlay').hidden) {
    if (ev.key === 'Escape') return closeOverlay();
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      const lis = [...$('overlay-list').children];
      if (!lis.length) return;
      lis[overlayIndex]?.classList.remove('sel');
      overlayIndex = (overlayIndex + (ev.key === 'ArrowDown' ? 1 : lis.length - 1)) % lis.length;
      lis[overlayIndex].classList.add('sel');
      lis[overlayIndex].scrollIntoView({ block: 'nearest' });
      return;
    }
    if (ev.key === 'Enter') {
      ev.preventDefault();
      const it = overlayItems[overlayIndex];
      if (it?.onPick) {
        closeOverlay();
        it.onPick();
      }
    }
    return;
  }
  if (document.querySelector('.dialog.settings, .dialog.handoff, .dialog.sendlog')) return;
  if (isModifierOnly(ev)) return; // 回数と二打鍵の途中を保つ
  const key = normalizeKey(ev);
  const mode = modeFor(ev.target, state.mode);
  // Vim 風の回数（5j など）。二打鍵の途中でも受ける（5gg）
  if (state.cursor === 'vim' && mode === 'read' && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
    const n = feedCount(key, state.count);
    if (n !== null) {
      state.count = n;
      ev.preventDefault();
      ev.stopPropagation();
      return renderKeyGuide();
    }
  }
  if ((state.pending || state.count) && key === 'Escape') {
    state.count = '';
    state.pending = null;
    ev.preventDefault();
    return renderKeyGuide();
  }
  const r = resolveKey(key, { mode, pending: state.pending, cursor: state.cursor });
  if (!r.consumed) {
    state.count = '';
    return;
  }
  ev.preventDefault();
  ev.stopPropagation();
  state.pending = r.pending;
  renderKeyGuide();
  if (r.action) {
    const count = state.count ? Number(state.count) : null;
    state.count = '';
    renderKeyGuide();
    ACTIONS[r.action]?.(count);
  }
}

// ---- ファイル名で開く（Ctrl+P） ----

/** 一覧の要素は {path, lang}。パスだけを並べる。 */
const filePaths = () => state.files.map((f) => f.path);

function fileOpen() {
  const items = (q) =>
    matchFiles(filePaths(), q, 50).map(({ path }) => {
      const cut = path.lastIndexOf('/') + 1;
      return {
        parts: [
          el(document, 'span', { class: 'name' }, [path.slice(cut)]),
          el(document, 'span', { class: 'loc' }, [` ${path.slice(0, cut)}`]),
        ],
        onPick: () => openLocation({ path, line: 1, col: 1 }),
      };
    });
  openOverlay('ファイル名で開く（飛び飛びの文字でよい。空白で区切ると両方を含む）', (q) =>
    setOverlayItems(items(q)),
  );
}

// ---- プロジェクトを開く（Ctrl+O・ヘッダーのパス） ----

async function projectPicker() {
  const list = await state.invoke('recent_projects').catch(() => []);
  const choose = {
    parts: [el(document, 'span', { class: 'name' }, ['フォルダを選ぶ…'])],
    onPick: async () => {
      const path = await state.invoke('pick_folder').catch(() => null);
      if (path) switchProject(path);
    },
  };
  const recent = list
    .filter((r) => r.exists && !r.current)
    .map((r) => ({
      parts: [
        el(document, 'span', { class: 'name' }, [r.path.split('/').pop() || r.path]),
        el(document, 'span', { class: 'loc' }, [` ${r.path}`]),
      ],
      onPick: () => switchProject(r.path),
    }));
  const gone = list.filter((r) => !r.exists).length;
  openOverlay(`プロジェクトを開く${gone ? `（見つからない ${gone} 件は省いた）` : ''}`, null, [
    choose,
    ...(recent.length ? [{ section: true, parts: ['最近のプロジェクト'] }, ...recent] : []),
  ]);
}

async function switchProject(path) {
  // 未保存の変更があるときは、1回目は止めて知らせ、同じ操作をもう一度したら破棄して進む
  if (editor.isDirty() && state.switchArmed !== path) {
    state.switchArmed = path;
    return status(
      `${state.path} の変更を保存していない。もう一度選ぶと変更を破棄して切り替える`,
      true,
    );
  }
  saveSessionNow();
  try {
    await state.invoke('open_project', { path });
  } catch (e) {
    return status(`開けない: ${e?.message ?? e}`, true);
  }
  // 画面は読み込み直す（ツリー・履歴・チャット・ピンを1つずつ差し替えるより確実）
  location.reload();
}

// ---- 前回の状態（プロジェクトごと） ----

function saveSessionNow() {
  if (!state.root) return;
  const at = here();
  storeSession(localStorage, state.root, {
    path: state.path,
    line: at?.line,
    col: at?.col,
    pane: state.pane,
  });
}
let sessionTimer = null;
function saveSessionSoon() {
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(saveSessionNow, 500);
}

async function restoreSession() {
  const s = loadSession(localStorage, state.root);
  const path = restorablePath(s, filePaths());
  if (path) await openLocation({ path, line: s.line, col: s.col }, { record: false });
  // 区画は開き直すが、カーソルは本文に置く（起動直後のキー操作が質問欄に入らないように）
  if (s?.pane === 'chat' || s?.pane === 'pins') showPane(s.pane);
  editor?.focus();
}

// ---- 外での変更の自動反映（Claude Code などが書き換えたとき） ----

const POLL_MS = 2000;
let polling = false;
async function pollChanges() {
  if (polling || document.hidden || !state.root) return;
  polling = true;
  try {
    const stamp = await state.invoke('project_stamp');
    if (state.stamp === null) {
      state.stamp = stamp;
      return;
    }
    if (stamp === state.stamp) return;
    state.stamp = stamp;
    await reloadFiles();
    await reloadOpenFile();
  } catch {
    // 一時的に読めないことがある（書き込みの途中など）。次の回にまた見る
  } finally {
    polling = false;
  }
}

async function reloadFiles() {
  const res = await tool('list_files', { limit: 5000 });
  if (!res.ok) return;
  const files = res.value.items;
  const same = (a, b) => a.length === b.length && a.every((f, i) => f.path === b[i].path);
  if (same(files, state.files)) return;
  state.files = files;
  state.tree = buildTree(files);
  renderTree();
}

async function reloadOpenFile() {
  if (!state.path) return;
  const now = await state.invoke('file_stamp', { path: state.path }).catch(() => null);
  if (now === state.openStamp) return;
  if (now === null) {
    state.openStamp = null;
    return status(`${state.path} は外で消された（または名前が変わった）`, true);
  }
  if (editor.isDirty()) {
    state.openStamp = now; // 同じ変更で何度も知らせない
    return status(
      `${state.path} は外で書き換えられた。未保存の変更があるので読み直していない`,
      true,
    );
  }
  const at = here();
  let opened;
  try {
    opened = await state.invoke('open_file', { path: state.path });
  } catch {
    return;
  }
  editor.open(opened.text, highlightLang(state.path) ?? opened.lang);
  editor.setReadOnly(state.mode !== 'edit');
  editor.goto(at.line, at.col);
  state.openStamp = opened.stamp ?? now;
  renderOutline();
  status(`${state.path} が外で書き換えられたので読み直した`);
}

// ---- 起動 ----

async function start() {
  const invoke = window.__TAURI__?.core?.invoke;
  if (typeof invoke !== 'function')
    return status('Tauri の外で開かれているため、道具を呼べない', true);
  state.invoke = invoke;

  state.theme = loadTheme(localStorage);
  applyTheme(state.theme, document.documentElement);
  try {
    state.keyguide = localStorage.getItem(KEYGUIDE_KEY) !== 'off';
    state.cursor = loadCursor(localStorage);
    state.zoom = loadZoom(localStorage);
    if (state.zoom !== 1) setZoom(state.zoom, { quiet: true });
  } catch {
    state.keyguide = true;
  }

  editor = createEditor($('editor'), {
    onCursor: (c, dirty) => {
      if (!moving) state.goal = null;
      $('mode').textContent =
        `${state.mode === 'edit' ? '編集' : '閲覧'}${dirty ? ' ・未保存' : ''}`;
      status(state.path ? `${state.path}  行 ${c.line}, 列 ${c.col}` : '');
      saveSessionSoon();
    },
  });

  window.addEventListener('keydown', onKeyDown, true);
  // Ctrl+ホイールで文字の大きさ（続けて回したときに刻みを飛ばさないよう、間を空ける）
  let wheelAt = 0;
  window.addEventListener(
    'wheel',
    (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      if (Date.now() - wheelAt < 120 || e.deltaY === 0) return;
      wheelAt = Date.now();
      ACTIONS[e.deltaY < 0 ? 'zoom:in' : 'zoom:out']();
    },
    { passive: false },
  );
  $('overlay-input').addEventListener('input', (e) => overlayOnInput?.(e.target.value));
  $('overlay').addEventListener('click', (e) => e.target === $('overlay') && closeOverlay());
  $('search-open').addEventListener('click', symbolSearch);
  $('project').addEventListener('click', projectPicker);
  window.addEventListener('beforeunload', saveSessionNow);
  $('theme-toggle').addEventListener('click', ACTIONS['view:theme']);
  $('settings-open').addEventListener('click', showSettings);
  $('nav-back').addEventListener('click', () => navigate('back'));
  $('nav-forward').addEventListener('click', () => navigate('forward'));
  // マウスの「戻る」「進む」ボタン（サイドボタン）
  window.addEventListener('mouseup', (e) => {
    if (e.button === 3 || e.button === 4) {
      e.preventDefault();
      navigate(e.button === 3 ? 'back' : 'forward');
    }
  });
  renderNavButtons();
  for (const b of document.querySelectorAll('.dir-buttons button')) {
    b.addEventListener('click', () => showHierarchy(b.dataset.dir));
  }
  $('tab-analysis').addEventListener('click', () => showPane('analysis'));
  $('tab-pins').addEventListener('click', () => showPane('pins'));
  // AI がピンを足したかもしれないので、回答のたびに一覧を読み直す
  window.__TAURI__?.event?.listen('ai-done', () => pins?.refresh());
  // AI が位置を開いて強調する（FR-13）。未保存の変更があれば openLocation が止める
  window.__TAURI__?.event?.listen('ai-open', async (ev) => {
    const at = ev.payload;
    // AI の操作で未保存の変更を捨てない（2回開かれても「破棄して進む」にしない）
    if (at.path !== state.path && editor.isDirty())
      return status(
        `AI が ${at.path}:${at.line} を開こうとした。未保存の変更があるので開かない`,
        true,
      );
    await openLocation({ path: at.path, line: at.line, col: 1 });
    if (state.path === at.path) editor.selectLines(at.line, at.end_line);
  });
  $('tab-chat').addEventListener('click', ACTIONS['ai:chat']);

  await refreshProject();
  $('trust').addEventListener('click', async () => {
    if (state.trusted) return;
    const granted = await state.invoke('grant_trust').catch(() => false);
    if (granted) {
      await refreshProject();
      status('信頼した。言語サーバによる意味解析は M-3 から使える');
    }
  });
  if (!state.root) {
    setMode('read');
    return projectPicker();
  }
  const res = await tool('list_files', { limit: 5000 });
  if (res.ok) {
    state.files = res.value.items;
    state.tree = buildTree(state.files);
    renderTree();
    status(`${res.value.total} ファイル${res.value.next_cursor ? '（5000 件まで表示）' : ''}`);
  }
  setMode('read');
  // 実機確認用の起動時の状態（MEGANE_OPEN / MEGANE_PANEL）
  const hint = await invoke('startup_hint').catch(() => null);
  if (hint?.open) {
    const [path, line] = hint.open.split(':');
    await openLocation({ path, line: Number(line) || 1, col: 1 });
    if (hint.panel && !['chat', 'settings', 'pins', 'handoff', 'sendlog'].includes(hint.panel))
      await showHierarchy(hint.panel);
  }
  if (hint?.panel === 'chat') ACTIONS['ai:chat']();
  if (hint?.panel === 'settings') showSettings();
  if (hint?.panel === 'pins') showPane('pins');
  if (hint?.panel === 'handoff') showHandoff();
  if (hint?.panel === 'sendlog') showSendLog();
  if (!hint?.open && !hint?.panel) await restoreSession();
  setInterval(pollChanges, POLL_MS);
  // 新しい版を黙って確かめる（あればヘッダーにボタンが出る）。起動の速さに響かないよう遅らせる
  setTimeout(() => checkUpdate({ invoke, status, quiet: true }), 3000);
  // 起動時間の計測（H-08）。計測時以外は Rust 側で何もしない
  invoke('mark_ready').catch(() => {});
}

window.addEventListener('DOMContentLoaded', start);
