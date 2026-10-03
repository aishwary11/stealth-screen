import tsParser from "@typescript-eslint/parser";
import sonarjs from "eslint-plugin-sonarjs";

// The complete SonarQube JS/TS analyzer rule set, so `npm run lint` enforces
// exactly what the Sonar sweep enforces. The complexity budget matches it too.
const sonarRules = {
  ...sonarjs.configs.recommended.rules,
  "sonarjs/cognitive-complexity": ["warn", 15],
};

const commonRules = {
  ...sonarRules,

  // Standard JS hygiene
  "no-unused-vars": "off", // handled by @typescript-eslint/no-unused-vars for TS
  "no-undef": "off", // TypeScript handles this
  "no-console": ["warn", { allow: ["error"] }],
  eqeqeq: ["error", "always"],
  "no-var": "error",
  "prefer-const": "error",
  "no-throw-literal": "error",
};

const jsRules = {
  ...commonRules,
  "no-unused-vars": "off",
  "no-undef": "error",
};

const tsRules = {
  ...commonRules,
  "@typescript-eslint/no-unused-vars": [
    "error",
    { argsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" },
  ],
};

const nodeGlobals = {
  require: "readonly",
  module: "readonly",
  exports: "readonly",
  __dirname: "readonly",
  __filename: "readonly",
  process: "readonly",
  console: "readonly",
  setTimeout: "readonly",
  clearTimeout: "readonly",
  setInterval: "readonly",
  clearInterval: "readonly",
  setImmediate: "readonly",
  clearImmediate: "readonly",
  ReadableStream: "readonly",
  navigator: "readonly",
  Buffer: "readonly",
  Promise: "readonly",
  Map: "readonly",
  Set: "readonly",
  Error: "readonly",
  JSON: "readonly",
  Boolean: "readonly",
  parseInt: "readonly",
  parseFloat: "readonly",
  String: "readonly",
  Number: "readonly",
  Object: "readonly",
  Array: "readonly",
  Math: "readonly",
  Date: "readonly",
  RegExp: "readonly",
};

const browserGlobals = {
  window: "readonly",
  document: "readonly",
  localStorage: "readonly",
  sessionStorage: "readonly",
  location: "readonly",
  history: "readonly",
  fetch: "readonly",
  XMLHttpRequest: "readonly",
  FormData: "readonly",
  Event: "readonly",
  CustomEvent: "readonly",
  MutationObserver: "readonly",
  IntersectionObserver: "readonly",
  ResizeObserver: "readonly",
  requestAnimationFrame: "readonly",
  cancelAnimationFrame: "readonly",
  alert: "readonly",
  confirm: "readonly",
  prompt: "readonly",
  getComputedStyle: "readonly",
  HTMLElement: "readonly",
  Element: "readonly",
  Node: "readonly",
  NodeList: "readonly",
  console: "readonly",
  setTimeout: "readonly",
  clearTimeout: "readonly",
  setInterval: "readonly",
  clearInterval: "readonly",
  Promise: "readonly",
  Map: "readonly",
  Set: "readonly",
  Error: "readonly",
  JSON: "readonly",
  Boolean: "readonly",
  parseInt: "readonly",
  parseFloat: "readonly",
  String: "readonly",
  Number: "readonly",
  Object: "readonly",
  Array: "readonly",
  Math: "readonly",
  Date: "readonly",
  RegExp: "readonly",
  navigator: "readonly",
  ReadableStream: "readonly",
};

export default [
  // ── Global ignores ──────────────────────────────────────────────────────
  {
    ignores: [
      "out/**",
      "dist/**",
      "build/**",
      "node_modules/**",
      "webapp/**",
      ".venv-whisper/**",
      "bin/**",
      "**/__pycache__/**",
      "*.html",
      "**/*.d.ts",
      "src/**/*.js",
      "src/**/*.js.map",
    ],
  },

  // ── TypeScript files (node/main-process) ────────────────────────────────
  {
    files: ["src/**/*.ts"],
    ignores: ["src/renderer/**"],
    plugins: {
      sonarjs,
      "@typescript-eslint": (await import("@typescript-eslint/eslint-plugin")).default,
    },
    languageOptions: {
      ecmaVersion: 2026,
      sourceType: "module",
      parser: tsParser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
      globals: nodeGlobals,
    },
    rules: tsRules,
  },

  // ── Vendored parser code (kept in its original ES5 style) ───────────────
  {
    files: ["src/renderer/shared/**/*.ts"],
    plugins: { sonarjs },
    languageOptions: {
      ecmaVersion: 2026,
      sourceType: "module",
      parser: tsParser,
      globals: { ...nodeGlobals, ...browserGlobals },
    },
    rules: sonarRules,
  },

  // ── TypeScript files (browser/renderer) ─────────────────────────────────
  {
    files: ["src/renderer/**/*.ts"],
    ignores: ["src/renderer/shared/**"],
    plugins: {
      sonarjs,
      "@typescript-eslint": (await import("@typescript-eslint/eslint-plugin")).default,
    },
    languageOptions: {
      ecmaVersion: 2026,
      sourceType: "module",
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
    files: ["src/**/*.js", "scripts/*.js"],
    ignores: ["src/renderer/**"],
    plugins: { sonarjs },
    languageOptions: {
      ecmaVersion: 2026,
      sourceType: "commonjs",
      globals: nodeGlobals,
    },
    rules: jsRules,
  },

  // ── Browser-side / renderer JS files ────────────────────────────────────
  {
    files: ["src/renderer/**/*.js"],
    plugins: { sonarjs },
    languageOptions: {
      ecmaVersion: 2026,
      sourceType: "script",
      globals: { ...nodeGlobals, ...browserGlobals },
    },
    rules: jsRules,
  },

  // ── Test files ──────────────────────────────────────────────────────────
  {
    files: ["test/**/*.js", "test/**/*.ts"],
    plugins: { sonarjs },
    languageOptions: {
      ecmaVersion: 2026,
      sourceType: "commonjs",
      globals: nodeGlobals,
    },
    rules: {
      ...jsRules,
      "no-console": "off",
    },
  },
];
