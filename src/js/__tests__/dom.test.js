import { describe, it, expect } from 'vitest';
import { el, fileItem } from '../core/dom.js';

describe('el', () => {
  it('文字列の子は HTML として解釈しない（NFR-16）', () => {
    const node = el(document, 'div', {}, ['<img src=x onerror="alert(1)">']);
    expect(node.querySelector('img')).toBeNull();
    expect(node.textContent).toBe('<img src=x onerror="alert(1)">');
  });

  it('クラスと要素の子を設定できる', () => {
    const child = el(document, 'span', {}, ['a']);
    const node = el(document, 'p', { class: 'x' }, [child, 'b']);
    expect(node.className).toBe('x');
    expect(node.textContent).toBe('ab');
  });
});

describe('fileItem', () => {
  it('パスと言語を文字として並べる', () => {
    const li = fileItem(document, { path: 'src/<b>.py', lang: 'python' });
    expect(li.tagName).toBe('LI');
    expect(li.querySelector('b')).toBeNull();
    expect(li.textContent).toBe('pythonsrc/<b>.py');
  });

  it('言語が無いときは空にする', () => {
    const li = fileItem(document, { path: 'README.md', lang: null });
    expect(li.firstChild.textContent).toBe('');
  });
});
