// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { cursorCharRight, insertNewlineAndIndent, deleteCharBackward } from '@codemirror/commands';
import { createEditor } from '../features/editor.js';

// jsdom には文字の位置を測る機能が無い（CodeMirror が描画のたびに呼ぶ）
const noRects = () => Object.assign([], { item: () => null });
Range.prototype.getClientRects ??= noRects;
Range.prototype.getBoundingClientRect ??= () => ({
  left: 0,
  right: 0,
  top: 0,
  bottom: 0,
  width: 0,
  height: 0,
});

function setup() {
  const parent = document.createElement('div');
  document.body.append(parent);
  const ed = createEditor(parent);
  ed.open('one\ntwo\nthree\n', null);
  return ed;
}

describe('閲覧モード', () => {
  it('本文は操作できる（矢印キーでカーソルが動く）が、書き換えはできない', () => {
    const ed = setup();
    expect(ed.view.state.readOnly).toBe(true);
    // editable を切ると本文にフォーカスが入らず、キーでカーソルを動かせない
    expect(ed.view.contentDOM.getAttribute('contenteditable')).toBe('true');
    expect(cursorCharRight(ed.view)).toBe(true);
    expect(ed.cursor().col).toBe(2);
    // Enter・Backspace に割り当てた命令は、閲覧モードでは何もしない
    expect(insertNewlineAndIndent(ed.view)).toBe(false);
    expect(deleteCharBackward(ed.view)).toBe(false);
    expect(ed.view.state.doc.toString()).toBe('one\ntwo\nthree\n');
  });

  it('編集モードでは書き換えられ、閲覧モードに戻すとまた書き換えられない', () => {
    const ed = setup();
    ed.setReadOnly(false);
    expect(insertNewlineAndIndent(ed.view)).toBe(true);
    ed.setReadOnly(true);
    expect(insertNewlineAndIndent(ed.view)).toBe(false);
    expect(ed.view.contentDOM.getAttribute('contenteditable')).toBe('true');
  });
});
