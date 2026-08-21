# TypeScript Migration Contract

This document is the single source of truth for the JavaScript → TypeScript
conversion of OpenCluely. Every converted file must satisfy it. Read it in full
before touching a file.

Two rules override everything else in this document:

1. **This is a translation, not a rewrite.** Behaviour must be identical.
2. **No classes.** The target architecture is functional.

---

## 1. What "translation, not rewrite" means

Do exactly this and nothing more: change the language, keep the program.

**Required:**

- Rename `foo.js` → `foo.ts`, delete the `.js`.
- Add type annotations.
- Convert classes to functions (§3).
- Convert `require`/`module.exports` to `import`/`export` (§4).

**Forbidden — every one of these is a defect, not an improvement:**

- Fixing a bug you notice. Report it in your final summary instead.
- Renaming any function, method, variable, property, IPC channel, config key,
  event name, or log message.
- Reordering statements, merging branches, collapsing `if`/`else` chains,
  replacing loops with array methods, or otherwise "tidying" logic.
- Deleting or rewording `console.*` or `logger.*` calls, including ones that
  look like debug leftovers.
- Deleting or reflowing comments. Comments here are load-bearing documentation;
  carry them across verbatim, attached to the same code.
- Adding features, options, parameters, validation, or error handling that the
  JavaScript did not have.
- Changing string literals, numeric constants, timeouts, or default values.
- Adding or removing dependencies.

If a mechanical translation genuinely cannot preserve behaviour, stop and say so
in your summary rather than inventing a fix.

---

## 2. Two kinds of module

Look at how the file exports itself. That decides its shape.

### 2a. Singleton modules → module-scoped state + named function exports

These export a *ready-made instance* today:

| File | Today |
| --- | --- |
| `src/core/logger.js` | `module.exports = new Logger()` |
| `src/core/config.js` | `module.exports = new ConfigManager()` |
| `src/managers/session.manager.js` | `module.exports = new SessionManager()` |
| `src/managers/window.manager.js` | `module.exports = new WindowManager()` |
| `src/services/capture.service.js` | `module.exports = new CaptureService()` |
| `src/services/llm.service.js` | `module.exports = new LLMService()` |
| `src/services/speech.service.js` | `module.exports = new SpeechService()` |
| `prompt-loader.js` | `module.exports = { promptLoader, ... }` |

There is exactly one instance, forever. So **the module is the instance**. Class
fields become module-scoped variables; methods become module-scoped functions.

```ts
// BEFORE (src/services/capture.service.js)
class CaptureService {
  constructor() {
    this.isCapturing = false;
    this.lastCapture = null;
  }

  listDisplays() {
    return screen.getAllDisplays();
  }

  async captureAndProcess(options = {}) {
    if (this.isCapturing) throw new Error('Capture already in progress');
    this.isCapturing = true;
    ...
  }

  _isValidArea(area) { ... }
}
module.exports = new CaptureService();
```

```ts
// AFTER (src/services/capture.service.ts)
let isCapturing = false;
let lastCapture: CaptureResult | null = null;

export function listDisplays(): Display[] {
  return screen.getAllDisplays();
}

export async function captureAndProcess(options: CaptureOptions = {}): Promise<CaptureResult> {
  if (isCapturing) throw new Error('Capture already in progress');
  isCapturing = true;
  ...
}

// Not exported: it was private (leading underscore) before.
function _isValidArea(area: unknown): boolean { ... }
```

Rules:

- `this.field` → a module-scoped `let` (mutable) or `const` (never reassigned).
- `this.method(...)` → `method(...)`.
- Everything the old class body did in `constructor()` becomes either an
  initialiser on the declaration or, if it is real work, an `initialize()`-style
  function — **but only if the constructor did real work**. Prefer initialisers.
  If the constructor called a method (e.g. `this.setupLogger()`), call that
  function once at module scope at the same point in the file where the class was
  instantiated, so it still runs at first `require`.
- **Public method names are preserved character for character.** Every consumer
  keeps calling `windowManager.showMainWindow()` unchanged (see §4).
- Private members keep their leading underscore and are simply not exported.
  `_probeFfmpeg` stays `_probeFfmpeg`. This keeps the diff readable.
- **Never export a mutable variable.** State is read through the same accessor
  functions the class had (`getStatus()`, `isAvailable()`, …). If a consumer read
  a field directly, add nothing — check whether one actually does, and only then
  add a getter function, and say so in your summary.

### 2b. Class-exporting modules → `createX()` factory

These export the *class* and are instantiated by their consumers:

| File | Today | Becomes |
| --- | --- | --- |
| `src/core/first-run.js` | `module.exports = FirstRunManager` | `export function createFirstRunManager(options?: FirstRunOptions): FirstRunManager` |
| `src/core/whisper-installer.js` | `module.exports = WhisperInstaller` | `export function createWhisperInstaller(options?: WhisperInstallerOptions): WhisperInstaller` |
| `src/services/whisper-worker.service.js` | `module.exports = WhisperWorkerService` | `export function createWhisperWorkerService(): WhisperWorkerService` |

The factory closes over what the constructor set and returns a frozen record of
functions. The exported *type* keeps the old class name, so `FirstRunManager` is
still a meaningful name in consumer code — it is now an interface, not a class.

```ts
// AFTER (src/core/first-run.js -> .ts)
export interface FirstRunOptions {
  envPath?: string;
  templatePath?: string;
}

export interface FirstRunManager {
  needsOnboarding(): boolean;
  ensureEnv(): void;
  markCompleted(): void;
  getStatus(): FirstRunStatus;
}

export function createFirstRunManager(options: FirstRunOptions = {}): FirstRunManager {
  const envPath = options.envPath ?? path.join(app.getPath('userData'), '.env');
  let completed = false;

  function _readEnv(): string { ... }       // private: not on the returned record

  function needsOnboarding(): boolean { ... }
  function ensureEnv(): void { ... }
  function markCompleted(): void { completed = true; ... }
  function getStatus(): FirstRunStatus { ... }

  return Object.freeze({ needsOnboarding, ensureEnv, markCompleted, getStatus });
}
```

Getters (`get venvPath()`, `get modelDir()`, `get venvPaths()` on
`WhisperInstaller`) become zero-argument functions on the record **only if a
consumer reads them**; check first. If nothing outside the module reads a getter,
keep it as an internal `function` and leave it off the record.

Call sites change from `new X(opts)` to `createX(opts)`. There are only three in
the whole tree:

- `main.js` → `new FirstRunManager({...})`, `new WhisperInstaller({...})`
- `src/services/speech.service.js` → `new WhisperWorkerService()`

### 2c. Already-functional modules → annotate only

`src/core/cert-policy.js`, `src/core/stealth-capabilities.js`,
`src/core/stealth-verify.js` already export plain functions and constants via
`module.exports = { ... }`. Convert `module.exports = { a, b }` to `export`
markers on the declarations. Do not restructure anything else.

### 2d. `main.js` → composition root

`ApplicationController` is instantiated once at the bottom of its own file and
nothing imports it. Convert it exactly like a §2a singleton: methods become
module-scoped functions, `this.x` becomes module-scoped state. Nothing needs to
be exported — the file is an entry point, so it may export nothing at all. The
`new ApplicationController()` + start call at the bottom becomes a direct call to
the function that used to be its constructor body.

---

## 3. No classes, no `this`

There must be zero `class` declarations and zero uses of `this` in converted
Node-side code. Not "fewer" — zero.

Exception: `lib/markdown.js` is vendored third-party code (see §7) and is not
converted at all.

---

## 4. Imports and exports

### Node-side files (main process)

```ts
// Node builtins: keep the node: prefix exactly as the source had it.
import fs from 'node:fs';
import path from 'node:path';

// npm packages with named exports
import { app, BrowserWindow, globalShortcut } from 'electron';
import { GoogleGenAI } from '@google/genai';

// Local singleton modules (§2a): namespace import, so call sites do not change.
import * as logger from '../core/logger';
import * as config from '../core/config';
import * as windowManager from '../managers/window.manager';

// Local factories (§2b) and plain functions (§2c): named import.
import { createWhisperInstaller } from './src/core/whisper-installer';
import { decideCertificateVerdict, BYPASS_HOSTS } from './src/core/cert-policy';
```

`import * as logger` is what keeps this migration safe: `logger.info(...)`,
`config.get(...)`, `windowManager.showMainWindow(...)` — thousands of call sites
— all stay byte-identical.

### Hard rules

- **Named exports only.** Never `export default`. Never `export =`.
  Under `module: "commonjs"` a named export emits `exports.foo = ...`, which is
  the exact runtime shape a not-yet-converted `.js` consumer's `require()`
  already expects. `export default` and `export =` change that shape and break
  interop mid-migration.
- Relative import paths stay **extensionless**: `'../core/logger'`, not
  `'../core/logger.js'`.
- Import paths are otherwise unchanged from the `require()` they replace.
- `import type { X }` for type-only imports.

### Renderer entry points — different rules, read carefully

These files are loaded by plain `<script src="...">` tags, not by a bundler or
`require`:

- `src/ui/main-window.js` (loaded by `index.html`)
- `src/ui/settings-window.js` (loaded by `settings.html`)
- `onboarding.js` (loaded by `onboarding.html`)
- `lib/mathrender.js` (loaded by `chat.html`, `llm-response.html`)

They **must have zero top-level `import` or `export` statements.** A single one
makes TypeScript treat the file as a module and emit
`Object.defineProperty(exports, "__esModule", ...)`, and `exports` does not exist
in a `<script>` context — that is a `ReferenceError` on page load that takes the
whole window down. This was verified empirically; it is not a theoretical
concern.

So for renderer files:

- Wrap the entire file body in an IIFE. Scripts share one global scope with each
  other, so top-level `function` declarations would leak and can collide.
- Expose to the page only what the page needs, explicitly, via `window`.
- Types come from `src/types/global.d.ts`, which is **ambient** — its
  declarations are globally visible with no import needed. Use `AppSettings`,
  `ElectronAPI`, etc. directly.
- Drop any `typeof module !== 'undefined' && (module.exports = ...)` guard; it
  was dead in a `<script>` context.

```ts
// src/ui/settings-window.ts
(() => {
  let settings: AppSettings | null = null;

  function init(): void { ... }

  document.addEventListener('DOMContentLoaded', init);
})();
```

If the page genuinely needs a handle (e.g. an inline `onclick` in the HTML calls
it), attach it deliberately and say so in your summary:

```ts
  // index.html binds these from inline handlers.
  (window as unknown as Record<string, unknown>).toggleRecording = toggleRecording;
```

---

## 5. Typing standards

- Prefer precise types. `unknown` plus narrowing beats `any`.
- `any` is permitted only where the value is genuinely dynamic (a raw SDK
  response, a JSON blob crossing IPC). Each use gets a one-line comment saying
  why.
- No `@ts-ignore`. `@ts-expect-error` only with a comment explaining the
  upstream limitation.
- No non-null assertions (`!`) where a real narrowing check is possible. Where
  the JavaScript already relied on a value being present, an explicit guard that
  throws or returns is better than `!` — but only if the JavaScript would have
  thrown anyway. Do not add new control flow.
- `catch (error)` needs no annotation: `useUnknownInCatchVariables` is off in
  `tsconfig.json` precisely so catch blocks translate unchanged.
- Function return types are required on exported functions. Inside a function
  body, inference is fine.
- Interfaces for object shapes; `type` for unions and aliases.
- `readonly` on arrays and properties that are never mutated.

### Shared types

`src/types/global.d.ts` is **ambient** and holds cross-cutting types
(`AppSettings`, IPC payloads, `ElectronAPI`, `Window` augmentation,
`StealthCapabilities`, `CaptureVerdict`, …).

**Do not edit `src/types/global.d.ts`.** Several files are converted in parallel
and concurrent edits to it will conflict. If you need a type added or changed
there, put the exact declaration you need in your final summary under a heading
`GLOBAL TYPES NEEDED` and use it as if it already existed. It will be added
centrally.

Types used by only one module belong in that module, exported from it.

Note: `global.d.ts` has no top-level `import`/`export` and must keep it that
way — a single one would stop `interface Window` from merging globally.

---

## 6. Verification before you finish

1. Re-read your `.ts` against the `.js` you deleted, side by side. Every branch,
   every log line, every comment, every literal accounted for.
2. Confirm zero `class` and zero `this` in Node-side files you converted.
3. Confirm the `.js` file is deleted and the `.ts` is at the same path.
4. For renderer files: confirm zero top-level `import`/`export`.
5. Do **not** run `npx tsc` — other files are converting at the same time and
   you will see errors that are not yours. A whole-tree compile runs afterwards.

---

## 7. The logger is gone — remove it as you convert

`src/core/logger.js` has been **deleted**, along with the `winston` and
`winston-daily-rotate-file` dependencies (32 transitive packages, 6.1 MB,
including the deprecated `moment`).

Why: it wrote every log line to `~/.OpenCluely/logs/application-<date>.log` and
kept 14 days of history plus a 30-day error log. For an app whose entire purpose
is to leave no trace on the machine, that is a persistent on-disk record of when
it ran and what it did. `console.*` writes to a console that does not exist in a
packaged desktop app, so diagnostics survive `npm run dev` and vanish in
production. That is the behaviour we want.

There are 349 call sites across 7 files. As you convert your file, apply this
mapping — it is not optional, and the file must not compile with any reference
to a logger left in it:

| Was | Becomes | Why |
| --- | --- | --- |
| `const logger = require('...logger').createServiceLogger('X')` | *delete the line* | no module to import |
| `logger.debug(msg, meta)` | **delete the whole statement** | `LOG_LEVEL` defaulted to `info`, so these already printed nothing. Deleting them preserves behaviour exactly and removes the most noise. |
| `logger.logPerformance(op, startTime, meta)` | **delete the whole statement** | dev-only timing telemetry; 7 sites |
| `logger.info(msg, meta)` | `console.log(msg, meta)` | |
| `logger.warn(msg, meta)` | `console.warn(msg, meta)` | |
| `logger.error(msg, meta)` | `console.error(msg, meta)` | |

Counts, so you can check your own work — every one of these must reach zero:

| File | logger refs |
| --- | --- |
| `main.js` | 74 |
| `src/managers/window.manager.js` | 79 |
| `src/services/llm.service.js` | 58 |
| `src/services/speech.service.js` | 51 |
| `src/services/whisper-worker.service.js` | 8 |
| `src/managers/session.manager.js` | 7 |
| `src/services/capture.service.js` | 4 |

Two things to be careful about:

- **Never leave a `catch` block empty.** If deleting a `debug` call would empty
  a catch block, keep a `console.error` there instead. A silently swallowed
  exception is a real regression; a missing debug line is not.
- **Watch for now-unused variables.** Deleting a `logPerformance` call can orphan
  a `const startTime = Date.now()`. If nothing else reads it, delete it too. If
  something does, leave it.

Preserve the message strings and the metadata objects exactly. `console.log`
takes the same `(message, meta)` shape and formats the object itself, so the
argument lists do not change.

---

## 8. Not converted

- **`lib/markdown.js`** — 1,725 lines of vendored third-party parser (an inlined
  copy of the long-unmaintained `markdown` npm package). It stays JavaScript.
  Retyping code we do not own, in the component that renders every AI answer, is
  risk with no return. `allowJs` stays on for it, `checkJs` stays off.
- `scripts/whisper_worker.py` — Python; a separate question entirely.

---

## 8. Your final summary

Report, in this order:

1. Files converted, with old and new line counts.
2. `GLOBAL TYPES NEEDED` — exact declarations to add to `src/types/global.d.ts`,
   or "none".
3. `PUBLIC API` — the exact exported signatures of each file you converted, so
   consumers can be checked against them.
4. `BUGS FOUND, NOT FIXED` — anything you noticed and deliberately left alone.
5. `UNCERTAIN` — anything you could not translate mechanically, and what you did.
