import tsParser from '@typescript-eslint/parser';
import sonarjs from 'eslint-plugin-sonarjs';

const commonRules = {
  // SonarQube-equivalent rules via eslint-plugin-sonarjs
  'sonarjs/no-duplicate-string':        ['warn', { threshold: 3 }],
  'sonarjs/cognitive-complexity':        ['warn', 20],
  'sonarjs/no-collapsible-if':           'warn',
  'sonarjs/no-redundant-boolean':        'warn',
  'sonarjs/prefer-immediate-return':     'warn',
  'sonarjs/no-identical-functions':      'warn',
  'sonarjs/no-small-switch':             'warn',
  'sonarjs/no-unused-collection':        'warn',
  'sonarjs/no-inverted-boolean-check':   'warn',
  'sonarjs/no-nested-template-literals': 'warn',

  // Standard JS hygiene
  'no-unused-vars':  'off', // handled by @typescript-eslint/no-unused-vars for TS
  'no-undef':        'off', // TypeScript handles this
  'no-console':      ['warn', { allow: ['error'] }],
  'eqeqeq':          ['error', 'always'],
  'no-var':          'error',
  'prefer-const':    'error',
  'no-throw-literal':'error',
};

const jsRules = {
  ...commonRules,
  'no-unused-vars':  'off',
  'no-undef':        'error',
};

const tsRules = {
  ...commonRules,
  '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
};

const nodeGlobals = {
  require: 'readonly',
  module: 'readonly',
  exports: 'readonly',
  __dirname: 'readonly',
  __filename: 'readonly',
  process: 'readonly',
  console: 'readonly',
  setTimeout: 'readonly',
  clearTimeout: 'readonly',
  setInterval: 'readonly',
  clearInterval: 'readonly',
  setImmediate: 'readonly',
  clearImmediate: 'readonly',
  ReadableStream: 'readonly',
  navigator: 'readonly',
  Buffer: 'readonly',
  Promise: 'readonly',
  Map: 'readonly',
  Set: 'readonly',
  Error: 'readonly',
  JSON: 'readonly',
  Boolean: 'readonly',
  parseInt: 'readonly',
  parseFloat: 'readonly',
  String: 'readonly',
  Number: 'readonly',
  Object: 'readonly',
  Array: 'readonly',
  Math: 'readonly',
  Date: 'readonly',
  RegExp: 'readonly',
};

const browserGlobals = {
  window: 'readonly',
  document: 'readonly',
  localStorage: 'readonly',
  sessionStorage: 'readonly',
  location: 'readonly',
  history: 'readonly',
  fetch: 'readonly',
  XMLHttpRequest: 'readonly',
  FormData: 'readonly',
  Event: 'readonly',
  CustomEvent: 'readonly',
  MutationObserver: 'readonly',
  IntersectionObserver: 'readonly',
  ResizeObserver: 'readonly',
  requestAnimationFrame: 'readonly',
  cancelAnimationFrame: 'readonly',
  alert: 'readonly',
  confirm: 'readonly',
  prompt: 'readonly',
  getComputedStyle: 'readonly',
  HTMLElement: 'readonly',
  Element: 'readonly',
  Node: 'readonly',
  NodeList: 'readonly',
  console: 'readonly',
  setTimeout: 'readonly',
  clearTimeout: 'readonly',
  setInterval: 'readonly',
  clearInterval: 'readonly',
  Promise: 'readonly',
  Map: 'readonly',
  Set: 'readonly',
  Error: 'readonly',
  JSON: 'readonly',
  Boolean: 'readonly',
  parseInt: 'readonly',
  parseFloat: 'readonly',
  String: 'readonly',
  Number: 'readonly',
  Object: 'readonly',
  Array: 'readonly',
  Math: 'readonly',
  Date: 'readonly',
  RegExp: 'readonly',
  navigator: 'readonly',
  ReadableStream: 'readonly',
};

export default [
  // ── Global ignores ──────────────────────────────────────────────────────
  {
    ignores: [
      'out/**',
      'dist/**',
      'build/**',
      'node_modules/**',
      'webapp/**',
      '.venv-whisper/**',
      'bin/**',
      '**/__pycache__/**',
      'src/renderer/shared/**',
      '*.html',
      '**/*.d.ts',
      'src/main/**/*.js',
      'src/main/**/*.js.map',
      'src/services/**/*.js',
      'src/services/**/*.js.map',
      'src/core/**/*.js',
      'src/core/**/*.js.map',
    ],
  },

  // ── TypeScript files (node/main-process) ────────────────────────────────
  {
    files: ['src/**/*.ts'],
    ignores: ['src/renderer/**'],
    plugins: { sonarjs, '@typescript-eslint': (await import('@typescript-eslint/eslint-plugin')).default },
    languageOptions: {
      ecmaVersion: 2026,
      sourceType: 'module',
      parser: tsParser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
      globals: nodeGlobals,
    },
    rules: tsRules,
  },

  // ── TypeScript files (browser/renderer) ─────────────────────────────────
  {
    files: ['src/renderer/**/*.ts'],
    plugins: { sonarjs, '@typescript-eslint': (await import('@typescript-eslint/eslint-plugin')).default },
    languageOptions: {
      ecmaVersion: 2026,
      sourceType: 'module',
      parser: tsParser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
      globals: { ...nodeGlobals, ...browserGlobals },
    },
    rules: tsRules,
  },

  // ── Node / Electron main-process JS files ──────────────────────────────
  {
    files: ['src/**/*.js', 'scripts/*.js'],
    ignores: ['src/renderer/**'],
    plugins: { sonarjs },
    languageOptions: {
      ecmaVersion: 2026,
      sourceType: 'commonjs',
      globals: nodeGlobals,
    },
    rules: jsRules,
  },

  // ── Browser-side / renderer JS files ────────────────────────────────────
  {
    files: ['src/renderer/**/*.js'],
    plugins: { sonarjs },
    languageOptions: {
      ecmaVersion: 2026,
      sourceType: 'script',
      globals: { ...nodeGlobals, ...browserGlobals },
    },
    rules: jsRules,
  },

  // ── Test files ──────────────────────────────────────────────────────────
  {
    files: ['test/**/*.js', 'test/**/*.ts'],
    plugins: { sonarjs },
    languageOptions: {
      ecmaVersion: 2026,
      sourceType: 'commonjs',
      globals: nodeGlobals,
    },
    rules: {
      ...jsRules,
      'no-console': 'off',
    },
  },
];
