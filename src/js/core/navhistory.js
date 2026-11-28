// navhistory.js — 戻る／進むの履歴（FR-04）。位置は {path, line, col}。

export function createHistory(limit = 100) {
  let stack = [];
  let index = -1;
  const same = (a, b) => a && b && a.path === b.path && a.line === b.line && a.col === b.col;
  return {
    /** 新しい位置へ移ったことを記録する。進む側の履歴は捨てる。同じ位置の連続は1つにまとめる。 */
    push(loc) {
      if (same(stack[index], loc)) return;
      stack = stack.slice(0, index + 1);
      stack.push(loc);
      if (stack.length > limit) stack.shift();
      index = stack.length - 1;
    },
    back() {
      if (index <= 0) return null;
      index -= 1;
      return stack[index];
    },
    forward() {
      if (index >= stack.length - 1) return null;
      index += 1;
      return stack[index];
    },
    current() {
      return stack[index] ?? null;
    },
    canBack: () => index > 0,
    canForward: () => index < stack.length - 1,
  };
}
