// citeview.js — AI の回答を、文と引用（出どころの印つき）の並びに分ける（FR-12, FR-36）。
//
// Rust が返す位置はバイト単位なので使わず、引用の文字列を前から順に探して分ける。

const LABEL = {
  supported: { mark: '✓', text: '出どころあり' },
  supported_but_changed: { mark: '△', text: '出どころあり（その後に変更）' },
  unsupported: { mark: '?', text: '出どころなし' },
};

export function provenanceLabel(p) {
  return LABEL[p] ?? LABEL.unsupported;
}

/**
 * @param {string} answer
 * @param {Array<{text: string, path: string, start_line: number, end_line: number, provenance: string}>} citations
 * @returns {Array<{kind: 'text', text: string} | {kind: 'cite', citation: object}>}
 */
export function segment(answer, citations) {
  const parts = [];
  let pos = 0;
  for (const c of citations) {
    const i = answer.indexOf(c.text, pos);
    if (i < 0) continue;
    if (i > pos) parts.push({ kind: 'text', text: answer.slice(pos, i) });
    parts.push({ kind: 'cite', citation: c });
    pos = i + c.text.length;
  }
  if (pos < answer.length) parts.push({ kind: 'text', text: answer.slice(pos) });
  return parts;
}

/** 出典の一覧（重複を除き、出てきた順）。 */
export function sourceList(citations) {
  const seen = new Set();
  return citations.filter((c) => {
    const k = `${c.path}:${c.start_line}-${c.end_line}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** 使ったトークンと費用の表示（OpenRouter の usage）。 */
export function usageText(usage) {
  if (!usage || typeof usage !== 'object') return '';
  const tokens = (usage.prompt_tokens ?? 0) + (usage.completion_tokens ?? 0);
  const cost = typeof usage.cost === 'number' ? ` · $${usage.cost.toFixed(4)}` : '';
  return tokens ? `${tokens} トークン${cost}` : '';
}

/** 好みの順に、一覧にあるモデルを選ぶ。 */
export function pickModel(models, saved, preferred) {
  const ids = new Set(models.map((m) => m.id));
  if (saved && ids.has(saved)) return saved;
  return preferred.find((p) => ids.has(p)) ?? models[0]?.id ?? null;
}
