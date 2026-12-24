# Stealth-Screen Improvement Roadmap

## Executive Summary

Stealth-Screen already uses a strong desktop stack:

- Tauri 2 for a small native shell
- Rust for capture, stealth, typing, voice, provider routing, and secure OS integration
- Svelte 5 for a lightweight per-window UI
- Whisper, native OCR, and optional cloud voice for the voice pipeline
- Separate AI, STT, platform, configuration, and chat modules

The best next improvement is not to replace this stack. It is to harden boundaries, reduce large-module complexity, make recovery observable, and add release-level verification across Windows and macOS.

## Priority 1: Correctness and Reliability

1. **Split the Rust command and runtime state into focused modules**
   - Move Tauri commands out of the large [lib.rs](/D:/Aish/Coding/Rust/Rs-SS/src-tauri/src/lib.rs).
   - Separate provider, chat, capture, voice, download, window, settings, and secrets command groups.
   - Keep [AppState](/D:/Aish/Coding/Rust/Rs-SS/src-tauri/src/lib.rs) as composition root only.
   - Benefit: smaller blast radius, clearer ownership, faster reviews, and easier tests.

2. **Replace ad-hoc state locking with typed state services**
   - Protect settings, chats, downloads, and provider state behind small service types.
   - Prefer short critical sections and explicit poison-error handling.
   - Avoid holding `Mutex` guards across network I/O or Tauri event emission.

3. **Make every background operation cancelable and recoverable**
   - Define a consistent cancellation contract for AI streaming, voice listening, model downloads, live watch, typing, and region selection.
   - Preserve partial streamed answers consistently.
   - Add terminal states such as `idle`, `running`, `paused`, `cancelled`, `failed`, and `completed`.

4. **Add structured error types at IPC boundaries**
   - Return stable error codes and user-safe messages instead of exposing raw `String`/provider details.
   - Centralize retry, timeout, and failover decisions.
   - Keep detailed provider responses in local logs, not in the UI or crash reports.

5. **Make configuration migrations explicit**
   - Use versioned settings and chat JSON schemas.
   - Merge missing fields with defaults and preserve unknown fields for forward compatibility.
   - Test upgrade paths from the previous settings and chat formats.

## Priority 2: Security and Privacy

1. **Complete a threat-model review**
   - Document trust boundaries for WebViews, OS APIs, providers, secrets, dropped files, logs, and updater/network traffic.
   - Add a documented list of sensitive fields and redact them from logs and diagnostics.

2. **Minimize secret exposure**
   - Continue using Windows Credential Manager and macOS Keychain.
   - Avoid retaining API keys in frontend state longer than necessary.
   - Add provider-key validation, removal, and key-rotation flows.
   - Prevent key values from being included in settings exports or error payloads.

3. **Validate every IPC input**
   - Apply length and type limits to prompts, file paths, model names, provider URLs, chat titles, and custom endpoints.
   - Constrain custom-provider URLs to HTTP/HTTPS and reject unsafe loopback or private-network behavior if it is not explicitly intended.
   - Canonicalize dropped paths and keep file-size limits server-side.

4. **Add release hardening**
   - Enable a signed Windows build and signed/notarized macOS release.
   - Pin GitHub Actions and Rust dependencies to reviewed versions.
   - Run dependency, secret, and license scanning on pull requests and releases.

5. **Write a privacy-preserving telemetry policy**
   - Default to local-only operational data.
   - If optional analytics are added, require consent, collect aggregate events only, and provide an export/delete mechanism.

## Priority 3: Performance

1. **Keep each window isolated, but remove frontend duplicate state**
   - Continue lazy-loading Answer, Snipper, Settings, and Onboarding surfaces.
   - Move shared domain logic into small pure modules and keep IPC in the HUD client.
   - Avoid keeping large chat history or transcript copies in every window.

2. **Profile the capture pipeline**
   - Benchmark full capture, native OCR, JPEG encoding, watch fingerprinting, and provider latency separately.
   - Add optional debug metrics for `capture_ms`, `ocr_ms`, `encode_ms`, `first_token_ms`, and `total_ms`.
   - Skip unchanged frames using a bounded cache, but avoid expensive hashing on the UI thread.

3. **Control memory around audio and AI streams**
   - Set explicit limits for chat history, retained transcripts, in-flight audio buffers, and dropped-file previews.
   - Keep streaming UI updates throttled to avoid one render per token.
   - Batch or coalesce Tauri events for live captions and model progress.

4. **Tune Rust builds without sacrificing portability**
   - Keep portable CPU defaults for distributed builds.
   - Retain optional CUDA/Vulkan/macOS acceleration features.
   - Track build size, startup time, memory use, and cold/capture latency in release reports.

## Priority 4: Architecture

Recommended target boundaries:

- `app/`: Tauri bootstrap, command registration, application state composition
- `ai/`: provider models, routing, retry/failover, cancellation, streaming
- `capture/`: platform-neutral capture contracts and frame processing
- `platform/windows/`: Windows-specific APIs
- `platform/macos/`: macOS-specific APIs
- `voice/`: STT engines, VAD, live sessions, model management
- `chats/`: schemas, migration, persistence, export
- `secrets/`: OS credential integration
- `ipc/`: payload types and stable error mapping

Keep platform trait implementations behind interfaces. Platform-specific behavior can remain Rust-native rather than introducing a cross-platform abstraction that becomes a second implementation burden.

## Priority 5: Frontend Quality

1. **Reduce `App.svelte` orchestration**
   - Extract bootstrap, event subscriptions, chat synchronization, drop handling, hotkeys, and window-specific behavior into composable controllers.
   - Use existing pure helpers such as `chatSync`, `readiness`, `singleFlight`, and `platform` for testable domain behavior.

2. **Use typed discriminated states**
   - Represent listening, streaming, download, capture, typer, and onboarding states as discriminated unions.
   - Avoid combinations of independent booleans that allow impossible UI states.

3. **Improve accessibility**
   - Verify keyboard navigation, visible focus, dialog semantics, labels, contrast, and status announcements.
   - Prevent decorative or hidden windows from retaining live focus.
   - Test reduced motion and high-contrast themes.

4. **Keep UI bundle budgets**
   - Enforce a bundle-size budget in CI.
   - Lazy-load Markdown, KaTeX, settings, and answer-only dependencies already isolated by surface.
   - Use one icon package consistently and remove unused exports.

## Priority 6: Testing and CI

The existing CI is already cross-platform and strict. The next layer should include:

1. **Rust property and integration tests**
   - Settings migration and backward compatibility
   - Chat JSON migration and corruption recovery
   - Provider failover ordering and cancellation
   - File size/extension boundaries
   - Capture rectangle and DPI edge cases
   - Window stealth and focus state transitions

2. **Frontend behavior tests**
   - Expand tests around chat merge conflict behavior
   - Test simultaneous stream, stop, retry, and chat-switch operations
   - Test setup/readiness transitions and every voice-provider configuration
   - Add keyboard-only interaction tests

3. **End-to-end desktop tests**
   - Add Windows smoke tests for snap, snip, answer window, settings, typing, and panic wipe.
   - Add macOS smoke tests for ScreenCaptureKit, Keychain, accessibility, and window sharing behavior.
   - Run only on a dedicated interactive runner or a maintained desktop automation runner.

4. **Release verification**
   - Verify installer signatures and launch from a clean machine.
   - Validate first-launch permissions and onboarding.
   - Test upgrade from the previous release.
   - Confirm bundles do not expose API keys or debug-only assets.

## Priority 7: Developer Experience

1. **Add repository automation**
   - Run `cargo fmt --check`, strict Clippy, frontend lint/check/test/build, and tests in pull-request CI.
   - Add a single cross-platform `dev`, `check`, and `clean` script documented in the README.
   - Define one pinned Rust toolchain and one Node LTS policy.

2. **Improve diagnostics**
   - Add correlation IDs per capture, voice turn, and AI request.
   - Add a local log export that redacts secrets and provider prompts if prompts are treated as sensitive.
   - Record application version, OS, architecture, provider family, and feature state with logs.

3. **Document architecture decisions**
   - Keep a short ADR directory for major choices:
     - Tauri 2 vs Electron
     - per-window Svelte bundles
     - provider-routing policy
     - secret storage
     - local Whisper/download format
     - chat persistence format

## High-Benefit Product Features

These features should be evaluated as user-facing improvements, not just technical additions. Prioritize them in small vertical slices so each feature includes backend support, UI, tests, and documentation.

### 1. Universal Follow-Up Search

- Add search across chat titles, questions, answers, voice transcripts, code, and dropped-file names.
- Add filters for provider, model, date, coding language, and chat.
- Support local full-text search before considering a database migration.
- Benefit: rapidly recover previous solutions, interview answers, debugging context, and generated code.

### 2. Prompt and Answer Templates

- Add reusable prompt presets for debugging, code review, test generation, system design, behavioral interviews, explanations, and optimization.
- Let users create custom templates with variables such as role, language, problem statement, and constraints.
- Add optional profile-aware templates for the candidate resume and target role.
- Benefit: faster and more consistent results with less repetitive prompt writing.

### 3. Context Packs

- Create named context packs containing files, pasted notes, repository details, job descriptions, and selected screenshots.
- Attach a context pack to a chat or one request.
- Show exactly which context is active and support token-budget warnings.
- Benefit: better answers for interviews, recurring projects, meetings, and complex debugging sessions.

### 4. Local Repository Understanding

- Add an opt-in repository picker that indexes selected source folders locally.
- Support symbol search, relevant-file retrieval, and a concise repository map.
- Include file names and line ranges in answers and make all references openable.
- Never read or upload unselected folders.
- Benefit: turn Stealth-Screen into a useful pair programmer for real codebases.

### 5. Clip and Solution Library

- Save valuable answers, code blocks, explanations, snippets, and voice moments.
- Organize favorites with tags and optional encrypted export/import.
- Add duplicate detection and quick insertion into future chats.
- Benefit: converts temporary answers into a searchable personal knowledge library.

### 6. Smart Capture Workflows

- Add capture presets for code errors, terminal output, diagrams, full pages, and selected editor regions.
- Remember the last few manual selections per monitor.
- Support crop adjustment before solving and add OCR confidence/status to the result.
- Benefit: less repeated setup and more accurate captures.

### 7. Live Meeting Notes

- Convert dual mic/speaker voice sessions into timestamped notes with action items, decisions, and unanswered questions.
- Add one-click export to Markdown or plain text.
- Keep processing local when offline Whisper is used and clearly label provider uploads.
- Benefit: useful for meetings, standups, demos, and technical discussions.

### 8. Task Runner and Verification

- Run language-specific checks against captured or pasted code when the local runtime is available.
- Detect build/test errors, suggest fixes, and rerun only affected checks.
- Support explicit allowlists for commands and working directories.
- Benefit: higher-confidence answers without automatically running unknown or unsafe commands.

### 9. Answer Confidence and Evidence

- Show answer source, provider, model, routing reason, and fallback history.
- Separate verified facts, assumptions, and suggestions in the UI.
- For repository context, link each important claim to the source file or line.
- Benefit: makes responses auditable and reduces blind trust in AI output.

### 10. Offline Answer and Voice Mode

- Promote Ollama and local Whisper into a clear fully offline profile.
- Block cloud STT/LLM routes in offline mode and prevent accidental provider uploads.
- Provide a local-model readiness dashboard with download status and hardware fit.
- Benefit: stronger privacy, travel use, and predictable operation without internet access.

### 11. Multi-Answer Comparison

- Let users run the same prompt against multiple enabled providers or models.
- Use provider/model, latency, cost, and answer-quality metadata to explain differences.
- Allow merge, select, copy, or send one answer to a follow-up chat.
- Benefit: users can choose the strongest answer instead of relying on one provider.

### 12. Cost, Latency, and Usage Dashboard

- Track local estimates of provider usage, token volume, request latency, first-token latency, and failed retries.
- Add monthly limits or warning thresholds for paid providers.
- Include an on-device-only default and never submit usage reports without consent.
- Benefit: better cost control and easier provider selection.

### 13. Team and Interview Profiles

- Add saved profiles for interview type, role, seniority, company, coding language, and answer style.
- Provide separate profiles for job interview, pair debugging, system design, and meetings.
- Apply profile context automatically only with visible active-state confirmation.
- Benefit: consistent assistance across recurring workflows.

### 14. Voice Commands

- Add safe, optional voice commands such:
  - Start/stop listening
  - Open chat or settings
  - Capture the screen
  - Copy or type the latest answer
  - Cancel the current request
- Require a configurable wake phrase or explicit push-to-talk trigger.
- Benefit: faster hands-free operation while reducing accidental actions.

### 15. Session Recovery and Resilience

- Create crash-resistant session checkpoints for active chats and in-flight answers.
- Add recover, discard, and export options after an unexpected app restart.
- Store failed requests in a small local retry queue.
- Benefit: no lost work and better behavior during updates or OS restarts.

### 16. Secure Transcript and Chat Sharing

- Export chat, code, meeting notes, and screenshots with an explicit secret/privacy review.
- Detect API keys, bearer tokens, passwords, private URLs, and PII before export.
- Offer encrypted archive export and optional one-time redaction profiles.
- Benefit: safe sharing without silently exposing sensitive content.

### 17. Accessibility and Vision Modes

- Add larger text presets, high-contrast themes, focus indicators, and reduced-motion mode.
- Support keyboard-only capture and answer workflows.
- Add concise screen-reader summaries for answers and live captions.
- Benefit: wider usability and less visual/physical fatigue.

### 18. Onboarding with Measured Readiness

- Replace one-time setup with a readiness checklist:
  - OS permissions
  - provider key
  - voice engine
  - downloaded model
  - capture and typing test
- Add a replayable self-test that reports exact failures and next steps.
- Benefit: reduces first-run friction and support requests.

### 19. Plugin or Skill Marketplace

- Expand the existing skills system with locally signed skill packs.
- Provide skills for DSA, system design, code review, DevOps, databases, security, and language frameworks.
- Sandbox custom skill scripts or, safer, support declarative prompt/profile data only.
- Benefit: specialization and a reusable ecosystem without executing untrusted code.

### 20. Automatic Session Summaries

- Generate a local summary after a chat reaches a size or inactivity threshold.
- Preserve decisions, open questions, important code, and next actions.
- Let users pin or edit the summary as new context.
- Benefit: long chats remain manageable without losing useful history.

### 21. Answer-to-Editor Integration

- Open a selected answer or code block directly in a known editor on Windows/macOS.
- Support configurable editor commands and `.desktop`/`.app` targets.
- Add diff preview before applying code to a working directory.
- Benefit: faster transition from reasoning to implementation.

### 22. Live Watch Rules

- Add configurable watch presets for build errors, test failures, terminal changes, UI changes, and log alerts.
- Support minimum interval, watch region, notification cooldown, and quiet hours.
- Keep a short change timeline instead of flooding the answer deck.
- Benefit: hands-off monitoring for debugging and build sessions.

## Feature Prioritization

### Immediate impact: build first

1. **Implemented:** Universal chat search across saved titles, prompts, answers, providers, models, and errors; local-only matching with direct navigation to the matching entry and a 50-result cap.
2. Prompt and answer templates
3. Context packs
4. Session recovery
5. Export/privacy review
6. Offline mode promotion
7. Smart capture workflows
8. Answer confidence and evidence

### Strong differentiation

1. Local repository understanding
2. Multi-answer comparison
3. Live meeting notes
4. Live watch rules
5. Answer-to-editor integration
6. Cost and latency dashboard

### Advanced roadmap

1. Voice commands
2. Plugin/skill marketplace
3. Task runner and verification
4. Secure team profiles and sharing

## Product Measures

The new features should be measured using outcomes, not only implementation completion:

- Median time to a usable first answer
- Percentage of answers solved in one request
- Percentage of captures that require manual recapture
- Voice-to-question latency
- Chat recovery success rate
- Crash or data-loss rate
- Offline success rate
- Provider failover success rate
- Export/privacy false-positive and false-negative rates
- Startup, capture, first-token, and memory budgets
- Feature adoption and 7-day retention

## Technology Choices

Keep the current stack unless a measured requirement disproves it:

| Area | Recommended choice | Reason |
|---|---|---|
| Desktop runtime | Tauri 2 + Rust | Native OS integration, strong privacy story, small bundle |
| Frontend | Svelte 5 | Small UI surface and fast per-window loading |
| AI transport | Reqwest streaming + existing cancellation token | Already native and avoids unnecessary server infrastructure |
| Local voice | Whisper `ggml` + Silero VAD | Good offline fit for a native desktop app |
| Cloud voice | Keep provider-specific adapters behind a trait | Isolated provider behavior and credentials |
| Persistence | Versioned JSON now; SQLite only if data/query needs grow | JSON is simple and sufficient for chats/settings until content becomes large |
| Configuration | Rust serde schemas plus frontend mirrors | Maintain one Rust-owned runtime schema and strict generated-boundary tests |
| Credentials | OS credential stores | Best fit for Windows/macOS local desktop secrets |

SQLite should be introduced only if chat search, attachment indexing, many concurrent sessions, or transaction-level history requires it. An immediate database rewrite would add migration and backup complexity without a demonstrated need.

## Recommended Execution Order

1. Establish a clean validation baseline and record every failing test.
2. Fix security and cancellation bugs before feature expansion.
3. Split the largest Rust and Svelte modules into service/feature boundaries.
4. Add settings/chat migration tests and structured error payloads.
5. Add capture, provider, and voice lifecycle tests.
6. Add desktop smoke automation and release integrity checks.
7. Measure bundle size, startup time, capture latency, first-token latency, memory, and download behavior.
8. Publish architecture and privacy documentation with each major release.

## Validation Baseline

The following repository checks should pass before and after each improvement batch:

```powershell
npm run lint
npm run check
npm test
npm run build

cd src-tauri
cargo fmt --all --check
cargo clippy --all-targets -- -D warnings
cargo test --locked
cd ..
```

The current implementation should not be changed in bulk at once. Make improvements in small batches, with tests for each behavior and no unrelated cleanup of existing worktree changes.
