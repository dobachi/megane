import js from '@eslint/js';

export default [
  js.configs.recommended,
  {
    files: ['src/js/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        window: 'readonly',
        document: 'readonly',
        console: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        location: 'readonly',
        DOMParser: 'readonly',
        navigator: 'readonly',
        Node: 'readonly',
        HTMLElement: 'readonly',
        localStorage: 'readonly',
        matchMedia: 'readonly',
      },
    },
    rules: {
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
      'no-console': ['warn', { allow: ['warn', 'error', 'info'] }],
      // NFR-16 / D-26: 不信データを HTML として描かない。innerHTML 系は使わない
      'no-restricted-properties': [
        'error',
        { property: 'innerHTML', message: 'textContent を使う（NFR-16）' },
        { property: 'outerHTML', message: 'textContent を使う（NFR-16）' },
        { property: 'insertAdjacentHTML', message: 'DOM を組み立てる（NFR-16）' },
      ],
    },
  },
  {
    ignores: ['dist/**', 'node_modules/**', 'src-tauri/**', 'src/js/__tests__/**'],
  },
];
