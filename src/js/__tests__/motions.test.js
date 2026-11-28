import { describe, it, expect } from 'vitest';
import { move, feedCount } from '../core/motions.js';

const at = (line, ch) => ({ line, ch });
const pos = (r) => [r.line, r.ch];

const code = [
  'def charge(order):', //  1
  '    total = sum(x.price for x in order)', //  2
  '', //  3
  '    pay(total)', //  4
  'class Gateway:', //  5
];

describe('move: 1文字・行', () => {
  it('h l は行の中で止まる', () => {
    expect(pos(move(code, at(1, 0), 'left'))).toEqual([1, 0]);
    expect(pos(move(code, at(1, 16), 'right', { count: 5 }))).toEqual([1, 17]);
  });

  it('j k は狙いの列を保ち、短い行を挟んでも戻る', () => {
    const a = move(code, at(2, 20), 'down');
    expect(pos(a)).toEqual([3, 0]);
    expect(pos(move(code, a, 'down'))).toEqual([4, 13]);
    expect(pos(move(code, { line: 4, ch: 13, goal: 20 }, 'up', { count: 2 }))).toEqual([2, 20]);
    expect(pos(move(code, at(1, 0), 'up'))).toEqual([1, 0]);
    expect(pos(move(code, at(5, 0), 'down', { count: 9 }))).toEqual([5, 0]);
  });

  it('0 ^ $', () => {
    expect(pos(move(code, at(2, 10), 'lineStart'))).toEqual([2, 0]);
    expect(pos(move(code, at(2, 10), 'firstNonBlank'))).toEqual([2, 4]);
    const e = move(code, at(1, 0), 'lineEnd');
    expect(pos(e)).toEqual([1, 17]);
    // $ のあとの上下は行末に付いていく
    expect(pos(move(code, e, 'down'))).toEqual([2, 38]);
  });

  it('gg G と回数つき（行番号）', () => {
    expect(pos(move(code, at(4, 3), 'top'))).toEqual([1, 0]);
    expect(pos(move(code, at(1, 0), 'bottom'))).toEqual([5, 0]);
    expect(pos(move(code, at(1, 0), 'bottom', { count: 4 }))).toEqual([4, 4]);
    expect(pos(move(code, at(1, 0), 'top', { count: 99 }))).toEqual([5, 0]);
  });
});

describe('move: 単語', () => {
  it('w は単語と記号の境目で止まり、空白と行をまたぐ', () => {
    expect(pos(move(code, at(1, 0), 'wordNext'))).toEqual([1, 4]); // def → charge
    expect(pos(move(code, at(1, 4), 'wordNext'))).toEqual([1, 10]); // charge → (
    expect(pos(move(code, at(1, 16), 'wordNext'))).toEqual([2, 4]); // ): → 次の行の total
    expect(pos(move(code, at(2, 38), 'wordNext'))).toEqual([3, 0]); // 空行で止まる
    expect(pos(move(code, at(5, 13), 'wordNext'))).toEqual([5, 13]); // 文書の終わり
  });

  it('b は前の単語の頭へ', () => {
    expect(pos(move(code, at(1, 10), 'wordPrev'))).toEqual([1, 4]);
    expect(pos(move(code, at(1, 6), 'wordPrev'))).toEqual([1, 4]);
    expect(pos(move(code, at(2, 4), 'wordPrev'))).toEqual([1, 16]);
    expect(pos(move(code, at(4, 4), 'wordPrev'))).toEqual([3, 0]);
    expect(pos(move(code, at(1, 0), 'wordPrev'))).toEqual([1, 0]);
  });

  it('日本語の識別子も単語として扱う', () => {
    expect(pos(move(['値 = 合計(x)'], at(1, 0), 'wordNext'))).toEqual([1, 2]);
    expect(pos(move(['値 = 合計(x)'], at(1, 4), 'wordNext'))).toEqual([1, 6]);
  });

  it('回数つきの w', () => {
    expect(pos(move(code, at(1, 0), 'wordNext', { count: 3 }))).toEqual([1, 11]);
  });
});

describe('move: 段落・半画面・括弧', () => {
  it('{ } は空行へ', () => {
    expect(pos(move(code, at(1, 0), 'paraNext'))).toEqual([3, 0]);
    expect(pos(move(code, at(3, 0), 'paraNext'))).toEqual([5, 13]);
    expect(pos(move(code, at(5, 0), 'paraPrev'))).toEqual([3, 0]);
    expect(pos(move(code, at(2, 0), 'paraPrev'))).toEqual([1, 0]);
  });

  it('Ctrl+D / Ctrl+U は画面の半分', () => {
    const long = Array.from({ length: 100 }, (_, i) => `line ${i}`);
    expect(pos(move(long, at(1, 0), 'halfDown', { page: 40 }))).toEqual([21, 0]);
    expect(pos(move(long, at(21, 0), 'halfUp', { page: 40 }))).toEqual([1, 0]);
  });

  it('% は対応する括弧へ（行をまたぐ・入れ子・逆向き）', () => {
    expect(pos(move(code, at(1, 0), 'matchBracket'))).toEqual([1, 16]);
    expect(pos(move(code, at(1, 16), 'matchBracket'))).toEqual([1, 10]);
    const js = ['f(a, [b, (c)],', '  d)'];
    expect(pos(move(js, at(1, 1), 'matchBracket'))).toEqual([2, 3]);
    expect(pos(move(js, at(2, 3), 'matchBracket'))).toEqual([1, 1]);
    expect(pos(move(['no brackets'], at(1, 0), 'matchBracket'))).toEqual([1, 0]);
  });

  it('空の文書でも落ちない', () => {
    for (const m of ['wordNext', 'wordPrev', 'down', 'bottom', 'paraNext', 'lineEnd']) {
      expect(pos(move([], at(1, 0), m))).toEqual([1, 0]);
    }
  });
});

describe('feedCount', () => {
  it('1-9 で始まり、0 は途中でだけ数字', () => {
    expect(feedCount('5', '')).toBe('5');
    expect(feedCount('0', '5')).toBe('50');
    expect(feedCount('0', '')).toBeNull();
    expect(feedCount('j', '5')).toBeNull();
  });
});
