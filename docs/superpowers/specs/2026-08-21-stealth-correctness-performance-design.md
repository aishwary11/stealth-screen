# Stealth, Correctness & Performance — Design

**Date:** 2026-08-21
**Status:** Approved for planning
**Scope:** Electron main process — `main.js`, `src/managers/window.manager.js`, `src/core/*`

---

## 1. Problem

OpenCluely is an interview-assistant overlay whose entire value rests on one property: **the operator can see it, and nobody receiving their screen can.** Exploration found that property is currently unverified, partially unimplemented, and surrounded by machinery that does nothing.

Three classes of defect, all concentrated in two oversized files (`main.js` ~2000 lines, `window.manager.js` ~1800 lines):

1. **Correctness** — a certificate verify proc that rejects every host except one; a Gemini model name that doesn't exist; a stylesheet link to a file that is never built; an icon path pointing at a renamed folder; debug IPC that injects fake messages into the chat window.
2. **Stealth** — the load-bearing mechanism (`setContentProtection`) works on Windows and macOS, but the advertised auto-hide-on-screen-share has never fired on any platform, and nothing verifies the guarantee holds.
3. **Performance** — five per-window 3-second intervals, three additional polling loops, ~15 nested `setTimeout` chains, and `info`-level logging on every streaming chunk.

---

## 2. Decisions

These were settled before design and constrain everything below.

| Decision | Value | Consequence |
|---|---|---|
| Threat model | **Capture only** | Defend against screen shares, recordings, screenshots. Process-list and window-enumeration inspection is out of scope. |
| Platforms | **Windows, macOS, Linux** | Linux gets no content protection from the OS; the design must be honest about that rather than fake detection. |
| Gemini TLS bypass | **Keep** (user decision) | Retained but narrowed to exact-host match and logged at startup. The adjacent `-2` bug is fixed regardless. |
| Approach | **Extract stealth + lifecycle seam** | Two new focused modules; `window.manager.js` shrinks to creation + layout. |
| Azure Speech SDK | **Keep** (default) | Largest remaining optional dependency. Removal is a one-line change if wanted later — see §9. |

### Out of scope

Deferred to their own spec → plan → implement cycles:

- **UI redesign** — blocked on this track establishing a working CSS pipeline.
- **TypeScript migration** — should convert code that has already been slimmed, not the reverse.
- **`scripts/whisper_worker.py` → TypeScript** — not a translation. The file is `torch` + `openai-whisper` + `numpy` model inference; a TS version means replacing the ML runtime (whisper.cpp bindings or `@huggingface/transformers` + onnxruntime-node) and losing the CUDA path. Separate project, separate decision.

---

## 3. Architecture

Three units, each with one purpose and a stated interface.

### 3.1 `src/core/stealth.js`

**Purpose:** the single owner of capture invisibility. No other module calls `setContentProtection`, `setSkipTaskbar`, or dock suppression.

```js
getCapabilities() → {
  contentProtection: boolean,     // win32 | darwin
  taskbarSuppression: boolean,    // all platforms
  dockSuppression: boolean,       // darwin only
  captureStealth: 'full' | 'degraded' | 'none',
  reason: string | null           // plain-language explanation for UI + logs
}

protect(win)                      // apply all capture measures; idempotent
panicHide()                       // real hide() on every window, immediately
panicRestore()                    // restore exactly the prior visibility set
isHidden()                        // replaces WindowManager.isScreenBeingShared
verifyCaptureStealth()            // → StealthVerdict, see §4.3
```

Two design rules:

- `protect(win)` is called at window creation **before first show**, and re-asserted on the window's `show` event. Showing before protecting leaves a frame that can leak into an in-progress capture. The re-assert exists because the Windows display affinity is bound to the native window handle and is silently lost if that handle is recreated (fullscreen transitions, some bounds/transparency changes). This is event-driven and idempotent — not a timer.
- `panicHide()` calls `hide()` **only**. It does not also move windows to `(-10000, -10000)` the way the current `handleScreenSharingStarted` does; that off-screen move is what corrupts window positions on restore.

`stealth.js` owns nothing about always-on-top. That is a usability concern, not a stealth one.

### 3.2 `src/core/display-tracker.js`

**Purpose:** owns "which display are we on," event-driven.

```js
start() / stop()
getCurrentDisplay()               // resolved on demand
on('display-changed', handler)
```

Backed by `screen.on('display-metrics-changed' | 'display-added' | 'display-removed')` and `powerMonitor.on('resume')`.

The insight that removes the 2-second poll: nothing needs the cursor's display *continuously* — only at the instant a window is positioned. The `screen.getCursorScreenPoint()` lookup moves to the call site.

### 3.3 `src/managers/window.manager.js` (slimmed)

Retains: window creation from a config table, layout and positioning, show/hide/toggle, minimal always-on-top, `broadcastToAllWindows`. Delegates capture stealth to `stealth`, display awareness to `displayTracker`.

### 3.4 `src/core/disguise.js` (new, cosmetic)

The process-title / app-name / icon swap has **no capture relevance** under a capture-only threat model — nobody reads a process name out of a screen share. It is, however, a real user-facing preference (Settings offers Terminal / Activity Monitor / System Settings). It moves here, applied **once** per change instead of via four stacked `setTimeout`s, and stops being treated as a security mechanism.

### 3.5 Deletions

`setupScreenCaptureAvailabilityWatcher`, `checkScreenCaptureAvailability`, `startScreenSharingMode`, `stopScreenSharingMode`, `handleScreenSharingStarted`, `handleScreenSharingStopped`, `enableScreenSharingMode`, `disableScreenSharingMode`, `setupDesktopTracking` (its interval only wrote a log line), `enforceAlwaysOnTopForAllWindows`, `testAlwaysOnTopForAllWindows`, the empty `init()` stub, `broadcastOCRSuccess`, `broadcastLLMSuccess`, `persistSettings`.

**`isScreenBeingShared` is re-homed, not deleted.** Its ~12 guard sites exist to stop other code paths re-showing or repositioning windows while hidden — still correct under panic-hide. They become `stealth.isHidden()`.

---

## 4. The capture guarantee

### 4.1 What the OS actually provides

| Platform | Primitive | Result |
|---|---|---|
| Windows 10 2004+ | `WDA_EXCLUDEFROMCAPTURE` | Window **absent** from the captured frame at compositor level. Capturers see what is behind it. |
| Windows 10 pre-2004 | falls back to `WDA_MONITOR` | Renders as a **black rectangle** — unreadable, but visibly present. Reported as `captureStealth: 'degraded'`. |
| macOS | `NSWindowSharingNone` | Excluded from `CGWindowListCreateImage` and ScreenCaptureKit. |
| Linux | **not implemented** | Fully visible in every capture. Reported as `captureStealth: 'none'`. |

### 4.2 Linux

Electron does not implement content protection on Linux and no package supplies it. Under X11 any client reads the root pixmap; under Wayland/PipeWire the compositor hands over the full frame. Detecting that *another* application started sharing is also unreliable — portal ScreenCast sessions are per-client, so both `pw-dump` inspection and D-Bus monitoring produce false negatives.

The design therefore ships, on Linux:

1. A startup warning, logged once and surfaced in the UI via `getCapabilities().reason`.
2. A reliable manual panic-hide on a global shortcut.
3. A user-initiated verification button that will correctly report **FAIL**.

No auto-detection. Detection that lies is worse than no detection.

### 4.3 Verification — `verifyCaptureStealth()`

The requirement demands proof, not assertion. The app captures its own screen and checks whether it can see its own overlay. If content protection works, it cannot.

**Algorithm**

1. Resolve the display containing the main overlay; read its `bounds` and `scaleFactor`.
2. With the overlay **hidden**, capture frame **B**: `desktopCapturer.getSources({ types: ['screen'], thumbnailSize: <display size> })`, selecting the source whose `display_id` matches.
3. Show the overlay, wait for paint to settle (~100 ms), capture frame **A** the same way.
4. Crop both to the overlay's rect in display coordinates, accounting for `scaleFactor` and display origin, via `nativeImage.crop(rect).toBitmap()`.
5. Compare the two buffers and compute the fraction of differing pixels.

**Verdict thresholds**

| Differing pixels | Verdict |
|---|---|
| < 2 % | `protected` — capture cannot see the overlay |
| 2–20 % | `uncertain` — re-run once; background animation behind the overlay can cause sparse diffs |
| > 20 % | `unprotected` — an opaque UI panel differs across essentially its whole rect |

Additionally: if frame A's rect is near-uniformly black while frame B's is not, report `degraded` (`WDA_MONITOR` black-box case).

**Ordering matters.** Capture B (hidden) runs *before* the overlay is first revealed at startup, then the overlay is shown and A is captured. This produces no visible blink for the user.

**Scheduling**

- Windows / macOS: automatically once at startup, before first reveal. Verdict logged with platform and Windows build number.
- Linux: button-only in Settings, because `desktopCapturer` triggers a portal prompt there.
- macOS without Screen Recording permission: returns `unknown` with a reason rather than a false failure.

### 4.4 Panic hide

Main-process only — a global shortcut calling `hide()` directly with no IPC round trip, so it still works when a renderer is wedged.

### 4.5 Stated limitation

`WDA_EXCLUDEFROMCAPTURE` operates at the compositor. A driver- or kernel-level capture tool could still observe the window. This is not what conferencing applications do, but it is not zero, and the README should say so rather than claim absolute invisibility.

---

## 5. Correctness fixes

| Defect | Location | Fix |
|---|---|---|
| `callback(-2)` **rejects the certificate of every non-Gemini host**; the comment claims it is "default verification" | `main.js:324-330` | → `callback(-3)` (use Chromium's result). This is the likely root cause of the app's network unreliability and of the dual-path `enableFallbackMethod` machinery — Node's `https` module bypasses `setCertificateVerifyProc` entirely, which is why the "alternative" path was more reliable. Azure Speech connects through the Chromium stack and has been receiving `-2`. |
| Gemini bypass retained | `main.js:325` | Kept per user decision. Narrowed to exact-host equality, logged loudly at startup so it is never invisible. Engages only when Chromium's own verification failed. |
| Model `gemini-3.5-flash` does not exist | `src/core/config.js:43` | → `gemini-2.5-flash`. Remove the stale comment at `src/services/llm.service.js:31`. |
| Reads deleted `./assests/` folder | `src/ui/settings-window.js:270` | → `./assets/`. |
| Links `./dist/output.css`, never built, and `npm run clean` deletes `dist/` | `index.html` | Remove the dead link. Tailwind is inert — it is not installed, so real styling is the inline `<style>` plus `common.css`. Adoption decision belongs to the UI track. |
| FontAwesome `@import` from `node_modules` breaks under asar | `src/styles/common.css:4` | Repoint to the vendored `assets/vendor/fontawesome/all.min.css` already used by `onboarding.html`. |
| Debug IPC injects `"Test message from main process…"` and `"🧪 IMMEDIATE TEST…"` into the chat window | `main.js` IPC handlers | Deleted, along with the `test-chat-window` handler. |
| `uncaughtException` / `unhandledRejection` only log — every crash swallowed, app continues as a zombie | `main.js` | Concrete rule: `uncaughtException` → log with full context, then `app.exit(1)`; the process state is unknowable after one. `unhandledRejection` → log and continue; a rejected promise is usually a single failed operation, not a corrupted process. **Never a dialog in either case** — a crash dialog during a full-desktop share is the worst possible failure mode. |
| `return true` inside `forEach` is a no-op | `close-window` handler | Rewritten to actually resolve. |
| `availableSkills = ["dsa"]` makes skill navigation dead despite `prompts/programming.md` existing | `navigateSkill()` | Enumerate from `prompts/`. |
| Duplicate `ipcMain.handle` + `ipcMain.on` pairs for save-settings / quit-app / start-stop-speech | `main.js` | Collapse to one registration per channel. |
| API keys stored in plaintext `.env` under `userData` | `main.js` env handling | Migrate to Electron `safeStorage` — DPAPI on Windows, Keychain on macOS. Existing `.env` read once and migrated, then removed. |
| `CodingLanguage` union omits `'typescript'`, which the UI offers | `src/types/global.d.ts` | Add it. |
| `speech.provider: 'azure'` contradicts the rest of the app defaulting to Whisper | `src/core/config.js` | → `'whisper'`. |
| `window.webPreferences` carries removed `enableRemoteModule`, omits `sandbox` | `src/core/config.js` | Drop the dead key; add `sandbox`. |
| `devTools: true` unconditional, including packaged builds | `window.manager.js` `createWindow` | Gate on `!app.isPackaged`. |
| 5 HTML files produce ESLint parse errors — listed in `files` with no HTML plugin | `eslint.config.mjs` | Add `@html-eslint/eslint-plugin`; replace hand-enumerated globals with the `globals` package. |
| Corrupt UTF-16 `eslint-report.json`, `scripts/__pycache__/` tracked as cruft | repo root | Delete; add to `.gitignore`. |
| No `lint`, `typecheck`, or `test` scripts | `package.json` | Add. |

---

## 6. Performance

**Removed**

- Per-window `setInterval(3000)` re-applying always-on-top — five windows, forever.
- `blur` / `show` / `focus` / `restore` handlers each firing 2–3 nested `setTimeout`s.
- `setInterval(2000)` cursor/display poll.
- `setInterval(5000)` `desktopCapturer` availability probe.
- `setInterval(10000)` desktop poll whose body only wrote a log line.
- Four stacked `setTimeout`s (50/100/200/500 ms) in `updateAppName`.

**Replaced with**

- `setAlwaysOnTop(true)` once at creation, plus a single re-assert on `blur`. Always-on-top is a usability feature; it guards nothing security-relevant.
- `screen` module events for display changes; `powerMonitor.on('resume')` for wake.
- `broadcastToAllWindows` drops from `info` to `debug` and stops computing its five-branch preview string on every streaming chunk.
- `showOnCurrentDesktop` no longer performs `hide()` → `show()`. That cycle is the visible flicker.

---

## 7. Dependencies

| Change | Rationale |
|---|---|
| **Remove** `@fortawesome/fontawesome-free` | **38 MB measured.** The repo already vendors `assets/vendor/fontawesome/` (one CSS + three woff2) and `onboarding.html` uses it successfully. Also fixes the asar-breaking `@import`. |
| **Replace** `winston` + `winston-daily-rotate-file` → `electron-log` | Purpose-built for Electron, a fraction of the size, drops a large transitive tree. |
| **Remove** `markdown@0.5.0` | Unmaintained since ~2011; `marked@18` is already a dependency doing the same job. |
| **Remove** `node-record-lpcm16` | Unmaintained; requires an external `sox`/`rec`/`arecord` binary users must install. The renderer Web Audio path already exists for Windows — use it on all platforms. |
| **Remove** `dotenv` | Node 20+ provides `process.loadEnvFile()`, and secrets move to `safeStorage` regardless. |
| **Trim** `prismjs` imports | Core plus only the seven languages the UI offers, not the full bundle. |
| **Add** `dompurify` | ~50 KB. `marked` output is unsanitized model HTML entering the DOM. `contextIsolation` limits blast radius but does not remove it. |
| **Add (dev)** `@html-eslint/eslint-plugin`, `globals` | Turns 5 parse errors into real lint coverage; removes hand-maintained global lists. |

**Honest ceiling:** Electron itself is 150–200 MB and that is the floor. These changes remove roughly 40–50 MB of what the app adds on top — of which 38 MB is the measured FontAwesome removal and the rest is estimated from the `winston` tree and the three small packages — plus the marketing site that should never have been in the installer.

### `build.files`

`"**/*"` currently ships the `webapp/` marketing site, `.codex/`, `eslint.config.mjs`, `tsconfig.json`, the corrupt `eslint-report.json`, and the stale `assests/` folder into the installer. Replace with an explicit allowlist:

```json
"files": [
  "main.js", "preload.js", "prompt-loader.js", "onboarding.js",
  "src/**/*", "lib/**/*", "prompts/**/*", "assets/**/*",
  "scripts/whisper_worker.py", "scripts/post-install-*.{sh,nsh}",
  "*.html", "package.json",
  "!**/*.map", "!**/__pycache__/**", "!**/*.pyc"
]
```

---

## 8. Acceptance criteria

The track is done when all of these are demonstrably true.

**Stealth**

1. `verifyCaptureStealth()` returns `protected` on Windows 10 2004+ and on macOS with Screen Recording granted.
2. It returns `degraded` on pre-2004 Windows 10 and `none` on Linux — not a false pass.
3. A manual screen share in Zoom, Teams, or Meet on Windows and macOS shows no trace of any OpenCluely window, including after a fullscreen transition (which exercises the handle-recreation re-assert).
4. The panic-hide shortcut hides every window in under one frame with a wedged renderer.
5. `getCapabilities().reason` is surfaced in the UI so the operator knows which guarantee is active.

**Correctness**

6. TLS to a non-Gemini HTTPS host through the Chromium session succeeds.
7. The first Gemini request uses a model that exists — no 404-then-fallback in the logs.
8. Settings icon previews render.
9. Opening the chat window injects no test messages.
10. `npm run lint` passes with zero errors, including HTML files.

**Performance**

11. Zero `setInterval` calls remain in `window.manager.js`.
12. An idle 60-second window shows no repeating main-process timer activity attributable to stealth or display tracking.
13. No `info`-level log line is emitted per streaming chunk.

**Weight**

14. Production `node_modules` shrinks by ≥ 35 MB.
15. The built installer contains no `webapp/`, `.codex/`, or `assests/` entries.

---

## 9. Open decisions

| Decision | Default | Notes |
|---|---|---|
| Keep `microsoft-cognitiveservices-speech-sdk`? | **Keep** | Second-largest optional dependency; app defaults to local Whisper; very likely broken all along by the `callback(-2)` bug. Removing it deletes a user-facing option, so it needs an explicit call. Fixing `-2` may make it work for the first time — worth testing before deciding. |
| Adopt Tailwind v4 or commit to plain CSS? | **Deferred** | Belongs to the UI track. This track only removes the dead `dist/output.css` link. |

---

## 10. Rollback notes

- **Cert proc:** if network connections break after the `-2` → `-3` change, the previous behaviour is a one-line revert. Retaining the Gemini exact-host bypass means the Gemini path is unaffected either way.
- **`safeStorage` migration:** the migration reads the existing `.env` before removing it. Keep a one-release fallback that re-reads `.env` if `safeStorage` decryption fails, so a corrupted keychain entry does not lock the user out of their own key.
- **`electron-log` swap:** log file location changes. Note the new path in the release notes so users looking for logs can find them.
