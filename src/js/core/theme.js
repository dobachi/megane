// theme.js — テーマ（NFR-17）。既定は OS に従い、ダーク／ライトに切り替えられる。

export const THEME_KEY = 'megane.theme';
const MODES = ['system', 'dark', 'light'];

/** 実際に使う色の組。 */
export function resolveTheme(mode, prefersDark) {
  if (mode === 'dark' || mode === 'light') return mode;
  return prefersDark ? 'dark' : 'light';
}

/** 切り替えの順: system → dark → light → system。 */
export function nextTheme(mode) {
  const i = MODES.indexOf(mode);
  return MODES[(i + 1) % MODES.length] ?? 'system';
}

export function themeLabel(mode) {
  return { system: 'OS に従う', dark: 'ダーク', light: 'ライト' }[mode] ?? 'OS に従う';
}

export function loadTheme(storage) {
  try {
    const v = storage?.getItem(THEME_KEY);
    return MODES.includes(v) ? v : 'system';
  } catch {
    return 'system';
  }
}

export function storeTheme(mode, storage) {
  try {
    storage?.setItem(THEME_KEY, mode);
  } catch {
    // 保存できなくても切り替え自体は効かせる
  }
}

/** ルート要素に反映する。system のときは属性を外し、CSS の prefers-color-scheme に任せる。 */
export function applyTheme(mode, rootEl) {
  if (mode === 'system') delete rootEl.dataset.theme;
  else rootEl.dataset.theme = mode;
}
