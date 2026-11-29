// sendlog.js — 送信ログ（OpenRouter に送った本文）の1件を、一覧の1行に縮める（S-9, NFR-07）。
//
// 1回の質問で、道具を呼ぶたびに会話全体を送り直すので、記録は質問より多い。
// 各行で「この送信で新しく足したもの」（末尾の質問か、道具の結果）を見せる。

function pad(n) {
  return String(n).padStart(2, '0');
}

/** 秒の時刻を、その場の時間帯で「YYYY-MM-DD HH:MM:SS」にする。 */
export function formatTime(secs) {
  const t = new Date(Number(secs) * 1000);
  if (Number.isNaN(t.getTime())) return '';
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())} ${pad(t.getHours())}:${pad(t.getMinutes())}:${pad(t.getSeconds())}`;
}

function oneLine(s, max) {
  const t = String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

/**
 * @param {{time: number, request: {model?: string, messages?: Array<{role: string, content?: string}>}}} entry
 * @returns {{time: string, model: string, messages: number, chars: number, added: string}}
 */
export function summarizeSend(entry, max = 80) {
  const req = entry?.request ?? {};
  const msgs = Array.isArray(req.messages) ? req.messages : [];
  let added = '';
  const last = msgs[msgs.length - 1];
  if (last?.role === 'tool') {
    let n = 0;
    for (let i = msgs.length - 1; i >= 0 && msgs[i].role === 'tool'; i--) n++;
    added = `道具の結果 ${n} 件`;
  } else if (last?.role === 'user') {
    added = `質問: ${oneLine(last.content, max)}`;
  } else if (last) {
    added = String(last.role);
  }
  return {
    time: formatTime(entry?.time),
    model: String(req.model ?? ''),
    messages: msgs.length,
    chars: JSON.stringify(req).length,
    added,
  };
}
