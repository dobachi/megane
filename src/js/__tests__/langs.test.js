import { describe, it, expect } from 'vitest';
import { highlightLang } from '../core/langs.js';

describe('highlightLang', () => {
  it('解析の対象言語', () => {
    expect(highlightLang('a/b.py')).toBe('python');
    expect(highlightLang('src/main.rs')).toBe('rust');
    expect(highlightLang('x.HPP')).toBe('cpp');
    expect(highlightLang('src/js/app.js')).toBe('javascript');
    expect(highlightLang('App.tsx')).toBe('tsx');
    expect(highlightLang('types.d.ts')).toBe('typescript');
  });

  it('表示だけの言語', () => {
    expect(highlightLang('package.json')).toBe('json');
    expect(highlightLang('src/index.html')).toBe('html');
    expect(highlightLang('style.css')).toBe('css');
    expect(highlightLang('README.md')).toBe('markdown');
    expect(highlightLang('.github/workflows/ci.yml')).toBe('yaml');
    expect(highlightLang('Cargo.toml')).toBe('toml');
    expect(highlightLang('Cargo.lock')).toBe('toml');
    expect(highlightLang('scripts/build.sh')).toBe('shell');
    expect(highlightLang('Makefile')).toBe('shell');
    expect(highlightLang('Dockerfile.dev')).toBe('dockerfile');
  });

  it('分からないものは null', () => {
    expect(highlightLang('LICENSE')).toBeNull();
    expect(highlightLang('a.bin')).toBeNull();
    expect(highlightLang('')).toBeNull();
    expect(highlightLang(null)).toBeNull();
  });
});
