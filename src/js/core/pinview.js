// pinview.js — ピンと依頼文の材料の表示用の純粋関数（FR-22, FR-40）。

/** 今のファイルとの照合の結果を、短い文と開く行にする。 */
export function locatedView(pin, located) {
  switch (located?.state) {
    case 'same':
      return { text: '', line: pin.start_line, warn: false };
    case 'moved':
      return { text: `${located.start_line} 行目に移動`, line: located.start_line, warn: false };
    case 'changed':
      return { text: '中身が変わった', line: pin.start_line, warn: true };
    case 'missing':
      return { text: 'ファイルが無い', line: pin.start_line, warn: true };
    default:
      return { text: '', line: pin.start_line, warn: false };
  }
}

export function pinLocation(pin) {
  return pin.start_line === pin.end_line
    ? `${pin.path}:${pin.start_line}`
    : `${pin.path}:${pin.start_line}-${pin.end_line}`;
}

/** 抜粋の1行目（一覧に出す）。 */
export function firstLine(excerpt, max = 60) {
  const l = (excerpt ?? '').split('\n').find((x) => x.trim()) ?? '';
  const t = l.trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

/** エディタの選択（または今の行）から、ピンにする範囲を決める。 */
export function pinRange(cursor, selection) {
  if (selection) return { start: selection.startLine, end: selection.endLine };
  return { start: cursor.line, end: cursor.line };
}

/**
 * 依頼文の根拠の候補を並べる。チャットの引用と、確認済みのピンだけを選べるようにする。
 * @returns {Array<{key: string, label: string, evidence: object|null, reason: string}>}
 */
export function evidenceOptions(sources) {
  const out = [];
  for (const c of sources?.citations ?? []) {
    out.push({
      key: `chat:${c.path}:${c.start_line}-${c.end_line}`,
      label: `${pinLocation(c)}（チャットの引用）`,
      evidence: c,
      reason: '',
    });
  }
  for (const item of sources?.pins ?? []) {
    const p = item.pin;
    const ok = item.confirmed;
    out.push({
      key: `pin:${p.id}`,
      label: `${pinLocation(p)}（ピン${p.memo ? `: ${firstLine(p.memo, 30)}` : ''}）`,
      evidence: ok
        ? {
            path: p.path,
            start_line: p.start_line,
            end_line: p.end_line,
            excerpt: p.excerpt,
            note: p.memo,
            source: 'pin',
          }
        : null,
      reason: ok ? '' : '未確認のピンは入れられない（ピンの区画で確認する）',
    });
  }
  return out;
}
