// langs.js — 拡張子から構文強調の言語を選ぶ。解析の対象言語（Rust 側 lang.rs）より広く、
// 表示だけの言語（JSON・HTML・CSS・Markdown・YAML・TOML・シェルなど）も含む。

const BY_EXT = {
  py: 'python',
  pyi: 'python',
  java: 'java',
  c: 'c',
  h: 'c',
  cc: 'cpp',
  cpp: 'cpp',
  cxx: 'cpp',
  hh: 'cpp',
  hpp: 'cpp',
  hxx: 'cpp',
  rs: 'rust',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'jsx',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'tsx',
  json: 'json',
  jsonc: 'json',
  html: 'html',
  htm: 'html',
  vue: 'html',
  svg: 'html',
  xml: 'html',
  css: 'css',
  scss: 'css',
  md: 'markdown',
  markdown: 'markdown',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'toml',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  go: 'go',
  sql: 'sql',
  diff: 'diff',
  patch: 'diff',
  properties: 'properties',
  ini: 'properties',
  cfg: 'properties',
};

const BY_NAME = {
  dockerfile: 'dockerfile',
  makefile: 'shell',
  '.bashrc': 'shell',
  '.profile': 'shell',
  '.gitignore': 'properties',
  '.editorconfig': 'properties',
  'cargo.lock': 'toml',
};

/** パスから構文強調の言語を返す。分からなければ null。 */
export function highlightLang(path) {
  if (typeof path !== 'string' || !path) return null;
  const name = path.split('/').pop().toLowerCase();
  if (BY_NAME[name]) return BY_NAME[name];
  if (name.startsWith('dockerfile')) return 'dockerfile';
  const dot = name.lastIndexOf('.');
  if (dot <= 0 && !name.startsWith('.')) return null;
  return BY_EXT[name.slice(dot + 1)] ?? null;
}
