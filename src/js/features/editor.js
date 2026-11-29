// editor.js — CodeMirror 6 の薄い包み（C-05, FR-02）。
//
// 既定は閲覧モード（読み取り専用）。位置は設計の規約（1始まり、列はコードポイント単位）で受け渡す。
// 構文強調は classHighlighter で CSS のクラスにし、色はテーマの色トークンで付ける（NFR-17）。

import { EditorState, Compartment } from '@codemirror/state';
import {
  EditorView,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
  keymap,
} from '@codemirror/view';
import { syntaxHighlighting, bracketMatching, indentOnInput } from '@codemirror/language';
import { megaHighlighter } from '../core/highlight.js';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
// 言語の構文定義は、その言語のファイルを開いたときに読み込む（起動を軽くする。NFR-01）
const legacy = (load) =>
  Promise.all([import('@codemirror/language'), load()]).then(([l, mode]) =>
    l.StreamLanguage.define(mode),
  );
const LOADERS = {
  python: () => import('@codemirror/lang-python').then((m) => m.python()),
  java: () => import('@codemirror/lang-java').then((m) => m.java()),
  c: () => import('@codemirror/lang-cpp').then((m) => m.cpp()),
  cpp: () => import('@codemirror/lang-cpp').then((m) => m.cpp()),
  rust: () => import('@codemirror/lang-rust').then((m) => m.rust()),
  javascript: () => import('@codemirror/lang-javascript').then((m) => m.javascript()),
  jsx: () => import('@codemirror/lang-javascript').then((m) => m.javascript({ jsx: true })),
  typescript: () =>
    import('@codemirror/lang-javascript').then((m) => m.javascript({ typescript: true })),
  tsx: () =>
    import('@codemirror/lang-javascript').then((m) =>
      m.javascript({ typescript: true, jsx: true }),
    ),
  json: () => import('@codemirror/lang-json').then((m) => m.json()),
  html: () => import('@codemirror/lang-html').then((m) => m.html()),
  css: () => import('@codemirror/lang-css').then((m) => m.css()),
  markdown: () => import('@codemirror/lang-markdown').then((m) => m.markdown()),
  yaml: () => import('@codemirror/lang-yaml').then((m) => m.yaml()),
  toml: () => legacy(() => import('@codemirror/legacy-modes/mode/toml').then((m) => m.toml)),
  shell: () => legacy(() => import('@codemirror/legacy-modes/mode/shell').then((m) => m.shell)),
  go: () => legacy(() => import('@codemirror/legacy-modes/mode/go').then((m) => m.go)),
  sql: () => legacy(() => import('@codemirror/legacy-modes/mode/sql').then((m) => m.standardSQL)),
  diff: () => legacy(() => import('@codemirror/legacy-modes/mode/diff').then((m) => m.diff)),
  properties: () =>
    legacy(() => import('@codemirror/legacy-modes/mode/properties').then((m) => m.properties)),
  dockerfile: () =>
    legacy(() => import('@codemirror/legacy-modes/mode/dockerfile').then((m) => m.dockerFile)),
};
const loaded = new Map();
function loadLanguage(language) {
  if (!LOADERS[language]) return Promise.resolve(null);
  if (!loaded.has(language))
    loaded.set(
      language,
      LOADERS[language]().catch(() => null),
    );
  return loaded.get(language);
}

/** 行内の UTF-16 オフセットとコードポイントの列（1始まり）の相互変換。 */
export function colFromOffset(lineText, offset) {
  return [...lineText.slice(0, offset)].length + 1;
}
export function offsetFromCol(lineText, col) {
  return [...lineText].slice(0, Math.max(0, col - 1)).join('').length;
}

export function createEditor(parent, { onCursor } = {}) {
  const lang = new Compartment();
  const ro = new Compartment();
  let saved = '';

  const extensions = (language, readOnly) => [
    lineNumbers(),
    highlightActiveLine(),
    highlightActiveLineGutter(),
    drawSelection(),
    history(),
    bracketMatching(),
    indentOnInput(),
    highlightSelectionMatches(),
    syntaxHighlighting(megaHighlighter),
    keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
    lang.of([]),
    // 閲覧モードは書き換えだけを禁じる（readOnly）。editable を切ると本文にフォーカスが入らず、
    // 矢印キー・PageUp/Down・Home/End でカーソルが動かない（標準の設定でキーで読み進められない）
    ro.of(EditorState.readOnly.of(readOnly)),
    EditorView.updateListener.of((u) => {
      if (u.selectionSet || u.docChanged) onCursor?.(api.cursor(), api.isDirty());
    }),
  ];

  const view = new EditorView({
    parent,
    state: EditorState.create({ doc: '', extensions: extensions(null, true) }),
  });
  let readOnly = true;

  const api = {
    view,
    open(text, language) {
      saved = text;
      view.setState(EditorState.create({ doc: text, extensions: extensions(language, readOnly) }));
      // 構文定義が届いたら差し込む（届く前に別のファイルを開いていたら何もしない）
      const doc = view.state.doc;
      loadLanguage(language).then((support) => {
        if (support && view.state.doc === doc)
          view.dispatch({ effects: lang.reconfigure(support) });
      });
    },
    setReadOnly(value) {
      readOnly = value;
      view.dispatch({ effects: ro.reconfigure(EditorState.readOnly.of(value)) });
    },
    goto(line, col = 1) {
      const doc = view.state.doc;
      const l = doc.line(Math.min(Math.max(1, line), doc.lines));
      const pos = l.from + Math.min(offsetFromCol(l.text, col), l.length);
      view.dispatch({
        selection: { anchor: pos },
        effects: EditorView.scrollIntoView(pos, { y: 'center' }),
      });
      view.focus();
    },
    /** 行の範囲を選択して見せる（AI が示した箇所の強調。FR-13）。 */
    selectLines(start, end) {
      const doc = view.state.doc;
      const a = doc.line(Math.min(Math.max(1, start), doc.lines));
      const b = doc.line(Math.min(Math.max(start, end), doc.lines));
      view.dispatch({
        selection: { anchor: a.from, head: b.to },
        effects: EditorView.scrollIntoView(a.from, { y: 'center' }),
      });
    },
    /** 行の配列（Vim 風の移動の計算に使う）。 */
    lines: () => view.state.doc.toString().split('\n'),
    /** 画面に見えている行数。 */
    pageLines() {
      const h = view.scrollDOM.clientHeight || 600;
      return Math.max(2, Math.floor(h / (view.defaultLineHeight || 18)));
    },
    /** カーソルを置く（ch は 0 始まりのコードポイント位置）。画面の外なら最小限だけ動かす。 */
    setCursor(line, ch) {
      const doc = view.state.doc;
      const l = doc.line(Math.min(Math.max(1, line), doc.lines));
      const pos = l.from + Math.min(offsetFromCol(l.text, ch + 1), l.length);
      view.dispatch({
        selection: { anchor: pos },
        effects: EditorView.scrollIntoView(pos, { y: 'nearest' }),
      });
    },
    cursor() {
      const head = view.state.selection.main.head;
      const l = view.state.doc.lineAt(head);
      return { line: l.number, col: colFromOffset(l.text, head - l.from) };
    },
    /** 選択範囲（無ければ null）。行単位で添付するので、選択を含む行全体を返す。 */
    selection() {
      const { from, to } = view.state.selection.main;
      if (from === to) return null;
      const doc = view.state.doc;
      const a = doc.lineAt(from);
      const b = doc.lineAt(to);
      return { text: doc.sliceString(a.from, b.to), startLine: a.number, endLine: b.number };
    },
    text: () => view.state.doc.toString(),
    isDirty: () => view.state.doc.toString() !== saved,
    markSaved() {
      saved = view.state.doc.toString();
    },
    focus: () => view.focus(),
  };
  return api;
}
