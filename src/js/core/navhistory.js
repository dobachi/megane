// navhistory.js — 戻る／進むの履歴（FR-04）。位置は {path, line, col}。
//
// 跳ぶ前の位置も記録する（jump）。同じファイルの中でカーソルを動かしただけなら、
// 履歴の今の項目をその位置に書き換え、項目を増やさない。

export function createHistory(limit = 100) {
  let stack = [];
  let index = -1;
  const same = (a, b) => a && b && a.path === b.path && a.line === b.line && a.col === b.col;
  /** 今の項目と同じファイルなら、今の位置で書き換える。 */
  const settle = (here) => {
    if (here && stack[index] && stack[index].path === here.path) stack[index] = { ...here };
  };
  const api = {
    /** 新しい位置へ移ったことを記録する。進む側の履歴は捨てる。同じ位置の連続は1つにまとめる。 */
    push(loc) {
      if (same(stack[index], loc)) return;
      stack = stack.slice(0, index + 1);
      stack.push({ ...loc });
      if (stack.length > limit) stack.shift();
      index = stack.length - 1;
    },
    /** `from`（今いる位置）から `to` へ跳ぶ。戻ると `from` に帰れる。 */
    jump(from, to) {
      if (from) {
        if (stack[index]?.path === from.path) settle(from);
        else api.push(from);
      }
      api.push(to);
    },
    /** 戻る。`here` を渡すと、今の項目をその位置にしてから戻る（進むで帰ってこられる）。 */
    back(here) {
      if (index <= 0) return null;
      settle(here);
      index -= 1;
      return stack[index];
    },
    forward(here) {
      if (index >= stack.length - 1) return null;
      settle(here);
      index += 1;
      return stack[index];
    },
    /** 直前の back / forward を取り消す（移動できなかったとき）。 */
    undo(direction) {
      index = Math.min(Math.max(index + (direction === 'back' ? 1 : -1), 0), stack.length - 1);
    },
    current() {
      return stack[index] ?? null;
    },
    canBack: () => index > 0,
    canForward: () => index < stack.length - 1,
  };
  return api;
}
