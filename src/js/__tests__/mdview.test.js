// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { renderMarkdown } from '../features/mdview.js';
import { markCitations } from '../core/markdown.js';

const box = (nodes) => {
  const div = document.createElement('div');
  div.append(...nodes);
  return div;
};

describe('renderMarkdown', () => {
  it('見出し・箇条書き・コード・表を要素にする', () => {
    const div = box(
      renderMarkdown(
        document,
        '## 流れ\n1. **読む** `x`\n2. 書く\n\n```js\nlet a = 1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |',
      ),
    );
    expect(div.querySelector('.md-h2').textContent).toBe('流れ');
    expect([...div.querySelectorAll('ol > li')].map((li) => li.textContent)).toEqual([
      '読む x',
      '書く',
    ]);
    expect(div.querySelector('ol strong').textContent).toBe('読む');
    expect(div.querySelector('pre.md-pre').dataset.lang).toBe('js');
    expect(div.querySelector('pre code').textContent).toBe('let a = 1;');
    expect(div.querySelectorAll('td')).toHaveLength(2);
  });

  it('HTML のような文字は要素にならない（文字として出る）', () => {
    const div = box(
      renderMarkdown(document, '<img src=x onerror="alert(1)"> と **<script>x</script>**'),
    );
    expect(div.querySelector('img')).toBeNull();
    expect(div.querySelector('script')).toBeNull();
    expect(div.textContent).toContain('<img src=x onerror="alert(1)">');
    expect(div.querySelector('strong').textContent).toBe('<script>x</script>');
  });

  it('リンクは開かせず、先をツールチップに出す', () => {
    const div = box(renderMarkdown(document, '[文書](javascript:alert(1))'));
    expect(div.querySelector('a')).toBeNull();
    expect(div.querySelector('.md-link').title).toBe('javascript:alert(1)');
  });

  it('引用の目印を引用ボタンに戻す。`…` で囲んだだけの引用はボタンだけ', () => {
    const c = { text: 'a.rs:1-3' };
    const { text, cites } = markCitations([
      { kind: 'text', text: '- 入口は `' },
      { kind: 'cite', citation: c },
      { kind: 'text', text: '`\n\n```\n' },
      { kind: 'cite', citation: c },
      { kind: 'text', text: '\n```' },
    ]);
    const citeNode = (x) => {
      const b = document.createElement('button');
      b.textContent = `✓ ${x.text}`;
      return b;
    };
    const div = box(renderMarkdown(document, text, { cites, citeNode }));
    const li = div.querySelector('li');
    expect(li.querySelector('button').textContent).toBe('✓ a.rs:1-3');
    expect(li.querySelector('code')).toBeNull();
    // コードブロックの中は文字に戻す（ボタンは置かない）
    expect(div.querySelector('pre').textContent).toBe('a.rs:1-3');
    expect(div.querySelector('pre button')).toBeNull();
  });
});
