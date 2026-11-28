import { describe, it, expect } from 'vitest';
import { segment, sourceList, provenanceLabel, usageText, pickModel } from '../core/citeview.js';

const c = (text, path, s, e, provenance) => ({
  text,
  path,
  start_line: s,
  end_line: e,
  provenance,
});

describe('segment', () => {
  it('文と引用を交互に並べる（日本語を含む）', () => {
    const a = '呼び出し元は api/checkout.py:44-52 と jobs/retry.py:31 です。';
    const parts = segment(a, [
      c('api/checkout.py:44-52', 'api/checkout.py', 44, 52, 'supported'),
      c('jobs/retry.py:31', 'jobs/retry.py', 31, 31, 'unsupported'),
    ]);
    expect(parts.map((p) => (p.kind === 'text' ? p.text : `[${p.citation.path}]`))).toEqual([
      '呼び出し元は ',
      '[api/checkout.py]',
      ' と ',
      '[jobs/retry.py]',
      ' です。',
    ]);
  });

  it('同じ引用が2回出ても順に対応づけ、見つからない引用は飛ばす', () => {
    const parts = segment('a.py:1 と a.py:1', [
      c('a.py:1', 'a.py', 1, 1, 'supported'),
      c('a.py:1', 'a.py', 1, 1, 'supported'),
      c('x.py:9', 'x.py', 9, 9, 'supported'),
    ]);
    expect(parts.filter((p) => p.kind === 'cite')).toHaveLength(2);
  });

  it('引用が無ければ文だけ', () => {
    expect(segment('ただの文', [])).toEqual([{ kind: 'text', text: 'ただの文' }]);
  });
});

describe('sourceList / provenanceLabel / usageText / pickModel', () => {
  it('出典は重複を除いて出てきた順', () => {
    const list = sourceList([
      c('a', 'a.py', 1, 2, 'supported'),
      c('b', 'b.py', 3, 3, 'unsupported'),
      c('a', 'a.py', 1, 2, 'supported'),
    ]);
    expect(list.map((x) => x.path)).toEqual(['a.py', 'b.py']);
  });

  it('出どころの印', () => {
    expect(provenanceLabel('supported').mark).toBe('✓');
    expect(provenanceLabel('supported_but_changed').text).toContain('変更');
    expect(provenanceLabel('bogus').text).toBe('出どころなし');
  });

  it('使った量', () => {
    expect(usageText({ prompt_tokens: 100, completion_tokens: 20, cost: 0.00123 })).toBe(
      '120 トークン · $0.0012',
    );
    expect(usageText(null)).toBe('');
  });

  it('モデルは保存したもの → 好みの順 → 先頭', () => {
    const models = [{ id: 'x/a' }, { id: 'openai/gpt-4o-mini' }];
    expect(pickModel(models, 'x/a', ['openai/gpt-4o-mini'])).toBe('x/a');
    expect(pickModel(models, 'gone', ['nope', 'openai/gpt-4o-mini'])).toBe('openai/gpt-4o-mini');
    expect(pickModel(models, null, ['nope'])).toBe('x/a');
    expect(pickModel([], null, ['nope'])).toBeNull();
  });
});
