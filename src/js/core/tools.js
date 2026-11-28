// tools.js — 道具層（C-04）を呼ぶ純粋なクライアント。
//
// UI のボタンも、後から入るアプリ内 AI も、Rust 側の `call_tool` だけを通って道具を呼ぶ（D-04）。
// invoke は依存注入にして、Tauri なしでテストできるようにする。

/**
 * 失敗を共通の形（DESIGN §4.1）にそろえる。
 * @param {unknown} err
 * @returns {{code: string, message: string, retryable: boolean, alternatives: string[]}}
 */
export function normalizeError(err) {
  if (err && typeof err === 'object' && typeof err.code === 'string') {
    return {
      code: err.code,
      message: typeof err.message === 'string' ? err.message : '',
      retryable: err.retryable === true,
      alternatives: Array.isArray(err.alternatives)
        ? err.alternatives.filter((a) => typeof a === 'string')
        : [],
    };
  }
  const message = typeof err === 'string' ? err : err instanceof Error ? err.message : '';
  return { code: 'transport', message, retryable: false, alternatives: [] };
}

/**
 * 道具を呼ぶ。成功なら {ok: true, value}、失敗なら {ok: false, error}。例外は投げない。
 * @param {(cmd: string, args: object) => Promise<unknown>} invoke
 * @param {string} name
 * @param {object} [input]
 */
export async function callTool(invoke, name, input = {}) {
  if (typeof name !== 'string' || name === '') {
    return { ok: false, error: normalizeError({ code: 'invalid_input', message: '道具名が空' }) };
  }
  try {
    const value = await invoke('call_tool', { name, input });
    return { ok: true, value };
  } catch (err) {
    return { ok: false, error: normalizeError(err) };
  }
}
