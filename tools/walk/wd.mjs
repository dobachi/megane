// wd.mjs — 依存なしの最小 WebDriver クライアント（W3C）。tauri-driver と話す。
//
// 使い方は tools/walk/s-*.mjs を見る。要素は CSS セレクタで探し、キーは W3C のキーコードで送る。

const KEY = {
  Enter: '\uE007',
  Escape: '\uE00C',
  Backspace: '\uE003',
  Tab: '\uE004',
  ArrowLeft: '\uE012',
  ArrowUp: '\uE013',
  ArrowRight: '\uE014',
  ArrowDown: '\uE015',
  Control: '\uE009',
  Shift: '\uE008',
  Alt: '\uE00A',
};
export { KEY };
const SHIFTED = '~!@#$%^&*()_+{}|:"<>?';

export async function session({ app, args = [], port = 4444 }) {
  const base = `http://127.0.0.1:${port}`;
  const call = async (method, path, body) => {
    const r = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      // 1回の呼び出しが返らないとき（ネイティブのダイアログが出たなど）に固まらないようにする
      signal: AbortSignal.timeout(path === '/session' ? 60000 : 20000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.value?.error) throw new Error(`${method} ${path}: ${JSON.stringify(j.value)}`);
    return j.value;
  };
  const s = await call('POST', '/session', {
    capabilities: { alwaysMatch: { 'tauri:options': { application: app, args } } },
  });
  const id = s.sessionId;
  const p = (x) => `/session/${id}${x}`;
  const ELEM = 'element-6066-11e4-a52e-4f735466cecf';

  const api = {
    id,
    /** ページ内で関数を走らせて結果を返す（読み取り用）。 */
    exec: (fn, ...a) =>
      call('POST', p('/execute/sync'), {
        script: `return (${fn}).apply(null, arguments)`,
        args: a,
      }),
    find: async (css) =>
      (await call('POST', p('/element'), { using: 'css selector', value: css }))[ELEM],
    click: async (css) => call('POST', p(`/element/${await api.find(css)}/click`), {}),
    /** 一連のキーを送る。修飾キーは [KEY.Control, 't'] のように同時押し。 */
    keys: async (...seq) => {
      const actions = [];
      for (const k of seq) {
        if (Array.isArray(k)) {
          for (const x of k) actions.push({ type: 'keyDown', value: x });
          for (const x of [...k].reverse()) actions.push({ type: 'keyUp', value: x });
        } else {
          for (const ch of [...k]) {
            // WebKitWebDriver は Shift の要る記号を Shift なしで送る（'_' が '-' になる）ので、明示的に押す
            const shift = SHIFTED.includes(ch) || (ch >= 'A' && ch <= 'Z');
            if (shift) actions.push({ type: 'keyDown', value: KEY.Shift });
            actions.push({ type: 'keyDown', value: ch }, { type: 'keyUp', value: ch });
            if (shift) actions.push({ type: 'keyUp', value: KEY.Shift });
          }
        }
      }
      await call('POST', p('/actions'), { actions: [{ type: 'key', id: 'kb', actions }] });
      await call('DELETE', p('/actions'));
    },
    shot: async (file) => {
      const b64 = await call('GET', p('/screenshot'));
      const { writeFile } = await import('node:fs/promises');
      await writeFile(file, Buffer.from(b64, 'base64'));
    },
    text: (css) => api.exec((c) => document.querySelector(c)?.innerText ?? null, css),
    wait: async (fn, { timeout = 8000, every = 150, what = '条件' } = {}) => {
      const end = Date.now() + timeout;
      for (;;) {
        const v = await fn().catch(() => null);
        if (v) return v;
        if (Date.now() > end) throw new Error(`待ちきれない: ${what}`);
        await new Promise((r) => setTimeout(r, every));
      }
    },
    /** 生の WebDriver 呼び出し（セッションの下のパス）。 */
    raw: (method, path, body) => call(method, p(path), body),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    close: () => call('DELETE', p('')),
  };
  return api;
}
