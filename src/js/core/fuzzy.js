// fuzzy.js — ファイル名で開く（Ctrl+P）のあいまい一致（純粋関数）。
//
// 問い合わせの文字が、パスの中に順に現れれば候補にする。点数は次を重く見る:
//   ファイル名（最後の / より後ろ）の中で当たる・連続して当たる・語の頭（/ _ - . や大文字の前）で当たる。
// 空白で区切った問い合わせは、どの語も当たるものだけを残す（「walk mjs」など）。

const BOUNDARY = /[/_\-. ]/;

/**
 * 1語の当たり方の点数。当たらなければ null。
 * @param {string} path
 * @param {string} q 小文字
 */
function scoreWord(path, q) {
  const lower = path.toLowerCase();
  const baseAt = path.lastIndexOf('/') + 1;
  // ファイル名だけで当たるなら、そちらを優先する
  const tries = [baseAt, 0];
  let best = null;
  for (const from of tries) {
    let score = 0;
    let pos = from;
    let prev = -2;
    let ok = true;
    for (const ch of q) {
      const i = lower.indexOf(ch, pos);
      if (i < 0) {
        ok = false;
        break;
      }
      score += 1;
      if (i === prev + 1) score += 5; // 連続
      // 語の頭（区切りの直後か、camelCase の小文字→大文字）。大文字が続く名前の中は頭にしない
      const camel = /[A-Z]/.test(path[i]) && /[a-z]/.test(path[i - 1] ?? '');
      if (i === 0 || BOUNDARY.test(path[i - 1]) || camel) score += 3;
      if (i >= baseAt) score += 2; // ファイル名の中
      prev = i;
      pos = i + 1;
    }
    if (!ok) continue;
    if (lower.slice(baseAt).startsWith(q)) score += 10; // ファイル名の先頭から
    // ファイル名の中で、問い合わせのすぐ後で語が切れる（walk → walk.mjs は WALKTHROUGH.md より上）
    const at = lower.indexOf(q, baseAt);
    if (at >= 0 && (at + q.length === path.length || BOUNDARY.test(path[at + q.length])))
      score += 4;
    if (best === null || score > best) best = score;
  }
  return best;
}

/**
 * @param {string[]} files ルートからの相対パス
 * @param {string} query
 * @param {number} [limit]
 * @returns {Array<{path: string, score: number}>} 点数の高い順（同点は短いパス・名前順）
 */
export function matchFiles(files, query, limit = 50) {
  const words = String(query ?? '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return [];
  const hits = [];
  for (const path of files) {
    let total = 0;
    for (const w of words) {
      const s = scoreWord(path, w);
      if (s === null) {
        total = null;
        break;
      }
      total += s;
    }
    if (total !== null) hits.push({ path, score: total });
  }
  hits.sort(
    (a, b) => b.score - a.score || a.path.length - b.path.length || a.path.localeCompare(b.path),
  );
  return hits.slice(0, limit);
}
