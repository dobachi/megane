// keymap.js — キーの割り当ての真実源（D-29）。ヘルプ・キーガイド・テストは、すべてここを読む。
//
// 方針は Tana と同じ: よく使う操作と慣習的なキーは1打、頻度の低い操作は二打鍵（リーダー＋1キー）。
// エディタは既定で「閲覧モード」（読み取り専用）で、1文字のキーと二打鍵はこのモードでだけ効く。
// 「編集モード」では Ctrl などの修飾つきのキーだけが効き、Esc で閲覧モードに戻る。

/** 修飾つき・特殊キー（両モードで効く）。キーは normalizeKey の形。 */
const CHORDS = {
  'Ctrl+t': { action: 'symbol:search', label: 'シンボル検索' },
  'Ctrl+p': { action: 'file:open', label: 'ファイル名で開く' },
  'Ctrl+o': { action: 'project:open', label: 'プロジェクトを開く' },
  'Ctrl+Shift+f': { action: 'text:search', label: 'テキスト検索' },
  'Alt+ArrowLeft': { action: 'nav:back', label: '戻る' },
  'Alt+ArrowRight': { action: 'nav:forward', label: '進む' },
  'Ctrl+s': { action: 'file:save', label: '保存', modes: ['edit'] },
  Escape: { action: 'mode:read', label: '閲覧モードへ', modes: ['edit'] },
  F1: { action: 'help:open', label: 'ヘルプ' },
  'Ctrl++': { action: 'zoom:in', label: '文字を大きく' },
  'Ctrl+-': { action: 'zoom:out', label: '文字を小さく' },
  'Ctrl+0': { action: 'zoom:reset', label: '文字の大きさを戻す' },
  // 配列によって + の出方が違う（US は Ctrl+=、日本語配列は Ctrl+Shift+; が Ctrl+Shift++）。ヘルプには出さない
  'Ctrl+=': { action: 'zoom:in', label: '文字を大きく', alias: true },
  'Ctrl+Shift++': { action: 'zoom:in', label: '文字を大きく', alias: true },
  'Ctrl+Shift+=': { action: 'zoom:in', label: '文字を大きく', alias: true },
  'Ctrl+;': { action: 'zoom:in', label: '文字を大きく', alias: true },
};

/** 閲覧モードの1打のキー。 */
const SINGLES = {
  e: { action: 'mode:edit', label: '編集モード' },
  '?': { action: 'help:open', label: 'ヘルプ' },
  a: { action: 'ai:chat', label: 'AI と相談' },
  m: { action: 'pin:add', label: 'ピン留め' },
};

/**
 * Vim 風のカーソル移動（設定で「Vim 風」にしたときだけ、閲覧モードで効く）。
 * 既存の二打鍵（g d など）と e（編集）はそのまま残し、i も編集モードの入口にする。
 */
const VIM_SINGLES = {
  h: { action: 'move:left', label: '左' },
  j: { action: 'move:down', label: '下' },
  k: { action: 'move:up', label: '上' },
  l: { action: 'move:right', label: '右' },
  w: { action: 'move:wordNext', label: '次の単語' },
  b: { action: 'move:wordPrev', label: '前の単語' },
  0: { action: 'move:lineStart', label: '行頭' },
  '^': { action: 'move:firstNonBlank', label: '行の最初の文字' },
  $: { action: 'move:lineEnd', label: '行末' },
  G: { action: 'move:bottom', label: '末尾の行（回数で行番号）' },
  '{': { action: 'move:paraPrev', label: '前の空行' },
  '}': { action: 'move:paraNext', label: '次の空行' },
  '%': { action: 'move:matchBracket', label: '対応する括弧' },
  i: { action: 'mode:edit', label: '編集モード' },
};
const VIM_CHORDS = {
  'Ctrl+d': { action: 'move:halfDown', label: '半画面下' },
  'Ctrl+u': { action: 'move:halfUp', label: '半画面上' },
};
const VIM_PREFIX_KEYS = { g: { g: { action: 'move:top', label: '先頭の行（回数で行番号）' } } };

/** 二打鍵: リーダー → { 続きのキー → 動作 }。 */
const PREFIXES = {
  g: {
    title: '移動',
    keys: {
      d: { action: 'goto:definition', label: '定義へ' },
      r: { action: 'goto:references', label: '参照' },
      c: { action: 'hier:incoming', label: '呼び出し元' },
      o: { action: 'hier:outgoing', label: '呼び出し先' },
      t: { action: 'hier:supertypes', label: '親型' },
      s: { action: 'hier:subtypes', label: '子型' },
    },
  },
  v: {
    title: '表示',
    keys: {
      t: { action: 'view:theme', label: 'テーマ切替' },
      k: { action: 'view:keyguide', label: 'キーガイド' },
      s: { action: 'view:settings', label: '設定' },
      p: { action: 'view:pins', label: 'ピン一覧' },
      h: { action: 'handoff:open', label: '依頼文' },
      l: { action: 'sendlog:open', label: '送信ログ' },
    },
  },
  y: {
    title: 'コピー',
    keys: {
      p: { action: 'copy:path', label: 'パス' },
      l: { action: 'copy:location', label: 'パス:行' },
    },
  },
};

/**
 * 修飾キーだけを押した（Shift・Ctrl・Alt・Meta の keydown）か。
 * これを普通のキーとして扱うと、「12G」の Shift で回数が消え、「g」の後の Shift で二打鍵が途切れる。
 * @param {{key: string}} ev
 */
export function isModifierOnly(ev) {
  return ['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock'].includes(ev.key);
}

/**
 * KeyboardEvent 相当から、表の引き方にそろえたキー名を作る。
 * 1文字のキーは Shift を含めず文字そのもの（'?' など）。修飾つきは 'Ctrl+Shift+f' のように小文字。
 * @param {{key: string, ctrlKey?: boolean, metaKey?: boolean, altKey?: boolean, shiftKey?: boolean}} ev
 */
export function normalizeKey(ev) {
  const mods = [];
  if (ev.ctrlKey || ev.metaKey) mods.push('Ctrl');
  if (ev.altKey) mods.push('Alt');
  const isChar = typeof ev.key === 'string' && ev.key.length === 1;
  if (ev.shiftKey && (mods.length > 0 || !isChar)) mods.push('Shift');
  const key = isChar && mods.length > 0 ? ev.key.toLowerCase() : ev.key;
  return mods.length > 0 ? `${mods.join('+')}+${key}` : key;
}

/**
 * キーを受けた要素から、キーの解決に使うモードを決める。
 * エディタ以外の入力欄（チャットの入力など）では 'input' とし、修飾つきのキーしか効かせない。
 * @param {{tagName?: string, isContentEditable?: boolean, closest?: Function}|null} target
 * @param {'read'|'edit'} mode
 */
export function modeFor(target, mode) {
  const tag = target?.tagName;
  const inEditor = typeof target?.closest === 'function' && target.closest('.cm-editor');
  if (inEditor) return mode;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable)
    return 'input';
  return mode;
}

/**
 * キーを解決する。
 * @param {string} key normalizeKey の結果
 * @param {{mode: 'read'|'edit'|'input', pending: string|null, cursor?: 'standard'|'vim'}} state
 * @returns {{action?: string, pending: string|null, consumed: boolean}}
 */
export function resolveKey(key, { mode, pending, cursor = 'standard' }) {
  const vim = cursor === 'vim';
  if (vim && mode === 'read' && VIM_CHORDS[key])
    return { action: VIM_CHORDS[key].action, pending: null, consumed: true };
  const chord = CHORDS[key];
  if (chord) {
    const ok = !chord.modes || chord.modes.includes(mode);
    return ok
      ? { action: chord.action, pending: null, consumed: true }
      : { pending, consumed: false };
  }
  if (mode !== 'read') return { pending: null, consumed: false };
  if (pending) {
    const next = PREFIXES[pending]?.keys[key] ?? (vim ? VIM_PREFIX_KEYS[pending]?.[key] : null);
    // 二打鍵の途中で知らないキーを押したら、取り消して何もしない（そのキーは食べる）
    return next
      ? { action: next.action, pending: null, consumed: true }
      : { pending: null, consumed: true };
  }
  if (PREFIXES[key]) return { pending: key, consumed: true };
  const single = SINGLES[key] ?? (vim ? VIM_SINGLES[key] : null);
  return single
    ? { action: single.action, pending: null, consumed: true }
    : { pending: null, consumed: false };
}

/**
 * キーガイドに出す項目。二打鍵の途中なら続きの一覧、そうでなければそのモードで効く主なキー。
 * @param {{mode: 'read'|'edit', pending: string|null}} state
 * @returns {{title: string|null, items: Array<{key: string, label: string}>}}
 */
export function keyGuide({ mode, pending, cursor = 'standard' }) {
  if (pending && PREFIXES[pending]) {
    const p = PREFIXES[pending];
    const extra = cursor === 'vim' ? (VIM_PREFIX_KEYS[pending] ?? {}) : {};
    const items = Object.entries({ ...p.keys, ...extra }).map(([k, v]) => ({
      key: k,
      label: v.label,
    }));
    return {
      title: `${pending} ${p.title}…`,
      items: [...items, { key: 'Esc', label: '取り消し' }],
    };
  }
  if (mode === 'edit') {
    return {
      title: '編集モード',
      items: [
        { key: 'Ctrl+S', label: '保存' },
        { key: 'Esc', label: '閲覧モードへ' },
        { key: 'Ctrl+T', label: 'シンボル検索' },
        { key: 'Alt+←', label: '戻る' },
      ],
    };
  }
  const g = PREFIXES.g.keys;
  const vimItems = cursor === 'vim' ? [{ key: 'hjkl w b', label: '移動' }] : [];
  return {
    title: null,
    items: [
      ...vimItems,
      { key: 'g d', label: g.d.label },
      { key: 'g r', label: g.r.label },
      { key: 'g c', label: g.c.label },
      { key: 'g t', label: g.t.label },
      { key: 'Ctrl+T', label: 'シンボル検索' },
      { key: 'Ctrl+P', label: 'ファイル' },
      { key: 'Alt+←', label: '戻る' },
      { key: 'e', label: '編集' },
      { key: 'a', label: SINGLES.a.label },
      { key: 'v', label: '表示…' },
      { key: 'y', label: 'コピー…' },
      { key: '?', label: 'ヘルプ' },
    ],
  };
}

/** ヘルプ画面の一覧（すべての割り当て）。 */
export function helpSections() {
  const chords = Object.entries(CHORDS)
    .filter(([, v]) => !v.alias)
    .map(([k, v]) => ({ key: k, label: v.label }));
  const singles = Object.entries(SINGLES).map(([k, v]) => ({ key: k, label: v.label }));
  const prefixes = Object.entries(PREFIXES).map(([leader, p]) => ({
    title: `${leader} … ${p.title}`,
    items: Object.entries(p.keys).map(([k, v]) => ({ key: `${leader} ${k}`, label: v.label })),
  }));
  const vim = [
    ...Object.entries(VIM_SINGLES),
    ...Object.entries(VIM_CHORDS),
    ...Object.entries(VIM_PREFIX_KEYS.g).map(([k, v]) => [`g ${k}`, v]),
  ].map(([k, v]) => ({ key: k, label: v.label }));
  return [
    { title: 'どこでも', items: chords },
    { title: '閲覧モード', items: singles },
    ...prefixes,
    { title: 'Vim 風のカーソル移動（設定で切替。回数つき: 5j など）', items: vim },
  ];
}
