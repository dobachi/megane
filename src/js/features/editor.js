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
import { classHighlighter } from '@lezer/highlight';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { python } from '@codemirror/lang-python';
import { java } from '@codemirror/lang-java';
import { cpp } from '@codemirror/lang-cpp';
import { rust } from '@codemirror/lang-rust';

const LANGS = { python, java, c: cpp, cpp, rust };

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
    syntaxHighlighting(classHighlighter),
    keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
    lang.of(LANGS[language]?.() ?? []),
    ro.of([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]),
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
    },
    setReadOnly(value) {
      readOnly = value;
      view.dispatch({
        effects: ro.reconfigure([EditorState.readOnly.of(value), EditorView.editable.of(!value)]),
      });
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
    cursor() {
      const head = view.state.selection.main.head;
      const l = view.state.doc.lineAt(head);
      return { line: l.number, col: colFromOffset(l.text, head - l.from) };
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
