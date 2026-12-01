<div align="center">

# Stealth Screen

**The invisible AI interview copilot.**

Real-time AI help on a stealth overlay that screen sharing cannot see.
Ask by voice or screenshot — answers stream in as you need them.

<p>
  <a href="https://github.com/aishwary11/stealth-screen/releases/latest"><img src="https://img.shields.io/github/v/release/aishwary11/stealth-screen?style=for-the-badge&label=Latest&color=111111&labelColor=000000" alt="Latest release" /></a>
  <a href="https://github.com/aishwary11/stealth-screen/releases"><img src="https://img.shields.io/github/downloads/aishwary11/stealth-screen/total?style=for-the-badge&color=111111&labelColor=000000" alt="Downloads" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache%202.0-111111?style=for-the-badge&labelColor=000000" alt="Apache 2.0 License" /></a>
  <img src="https://img.shields.io/badge/Platforms-Windows%20%7C%20macOS%20%7C%20Linux-111111?style=for-the-badge&labelColor=000000" alt="Platforms" />
</p>

<a href="https://aishwary11.github.io/stealth-screen"><b>Website</b></a> &nbsp;·&nbsp;
<a href="#download">Download</a> &nbsp;·&nbsp;
<a href="#quick-start">Quick start</a> &nbsp;·&nbsp;
<a href="#how-it-works">How it works</a> &nbsp;·&nbsp;
<a href="#keyboard-shortcuts">Shortcuts</a>

`Electron` · `TypeScript` · `Tailwind v4` · `Gemini` · `Whisper` · `Azure Speech`

</div>

> [!TIP]
> **You see the answer. The call does not.** Stealth Screen renders its overlay
> with capture-protection flags, so conferencing and recording tools — Zoom,
> Meet, Teams, Discord, OBS — never pick it up.

## What it is

Stealth Screen is a desktop app for technical interviews and practice. It places a small overlay on your screen that recording and conferencing tools do not capture. You can speak a question or take a screenshot, and the AI answers in real time. The answer streams into a floating window and an optional chat panel, with clean code blocks and formatted output.

It is free and open source. Processing stays on your machine, and the only thing that leaves your device is the request you send to the AI provider.

## Highlights

|                              |                                                                                                      |
| :--------------------------- | :--------------------------------------------------------------------------------------------------- |
| 🫥 **Invisible overlay**     | Windows stay out of Zoom, Google Meet, Microsoft Teams, Discord, and OBS captures.                   |
| 🎙️ **Flexible local voice**  | Manual start/stop capture or automatic voice-activity detection — no fixed-timer sentence cuts.      |
| ⚡ **Streamed answers**      | Route voice replies to chat, the floating overlay, or both — fully configurable.                     |
| 🖼️ **Direct image analysis** | Screenshots go straight to Gemini for visual reasoning. No slow OCR step in between.                 |
| 🧠 **Session memory**        | The whole conversation is remembered — follow-ups, edge cases, and optimizations keep context.       |
| 🌐 **Language aware**        | Tailored answers for C, C++, C#, Go, Java, JavaScript, Python, Rust, TypeScript, and more.           |
| 🕶️ **Stealthy by design**    | Runs under ordinary system names, ships with zero telemetry, keeps your session local.               |
| 🖥️ **Cross platform**        | Pre-built installers for Windows and Linux (.deb, .AppImage). macOS runs from source in one command. |

## Screenshots

<div align="center">

<img src="docs/screenshots/toolbar.png" alt="The compact toolbar overlay" width="420" />

<p><em>The entire app: a 343px toolbar that screen sharing cannot see.</em></p>

<table><tr>
<td><img src="docs/screenshots/llm-response.png" alt="AI answer overlay" width="424" /></td>
<td><img src="docs/screenshots/chat.png" alt="Chat window" width="424" /></td>
</tr><tr>
<td align="center"><sub>Streamed answer with code &amp; complexity</sub></td>
<td align="center"><sub>Live transcription &amp; chat</sub></td>
</tr></table>

<img src="docs/screenshots/settings.png" alt="Settings with capture-stealth verification" width="420" />

<p><em>Settings — the capture-stealth check <b>proves</b> the overlay is invisible, live.</em></p>

</div>

## Download

Pre-built installers are published with every release. These links always point at the newest version.

| Platform                | File                                                                       | Notes                                                  |
| :---------------------- | :------------------------------------------------------------------------- | :----------------------------------------------------- |
| Windows                 | [Setup .exe](https://github.com/aishwary11/stealth-screen/releases/latest) | NSIS installer. Adds a Start Menu shortcut.            |
| Linux (Debian / Ubuntu) | [.deb](https://github.com/aishwary11/stealth-screen/releases/latest)       | Pulls system deps automatically (Python, ffmpeg, GTK). |
| Linux (universal)       | [.AppImage](https://github.com/aishwary11/stealth-screen/releases/latest)  | No install. Run `chmod +x` then launch.                |

> [!NOTE]
> **macOS:** there is no pre-built download. The app is unsigned and un-notarized, so Gatekeeper blocks it as "damaged and can't be opened." Run from source instead — see [Quick start](#quick-start). It is a one-line `./setup.sh` once Node.js is installed.

Builds ship with SHA-256 checksums, and each release lists the full set of commits it includes.

The website at [aishwary11.github.io/stealth-screen](https://aishwary11.github.io/stealth-screen) detects your operating system and offers the right installer directly.

## Quick start

If you would rather build from source, three steps are all it takes.

```bash
# 1 — clone
git clone https://github.com/aishwary11/stealth-screen.git
cd stealth-screen

# 2 — set up (installs deps, creates .env, bootstraps Whisper, launches)
./setup.sh

# 3 — add your Gemini key in the Settings window that opens on first launch
```

Get a free key from [Google AI Studio](https://aistudio.google.com/) and paste it in, or edit `.env` directly. Multiple keys can be provided as a pipe-separated list (`KEY1|KEY2`) for automatic rotation when one hits its rate limit. Changes are picked up without a restart.

<details>
<summary><b>Platform notes</b></summary>

- On Windows, use Git Bash (included with Git for Windows) or WSL to run `setup.sh`.
- On macOS and Linux, your normal terminal works.
- **macOS users must build from source** — there is no pre-built `.dmg`. Because the app is unsigned, a downloaded build would be blocked by Gatekeeper; running from source avoids that entirely.
- No manual `npm` commands are needed. The script handles everything.

</details>

<details>
<summary><b>Setup script options</b></summary>

```bash
./setup.sh --build                # Build a distributable for your OS
./setup.sh --ci                   # Use npm ci instead of npm install
./setup.sh --no-run               # Set up only, do not launch
./setup.sh --install-system-deps  # Install sox for the microphone (optional)
./setup.sh --skip-whisper         # Skip the local Whisper bootstrap
```

</details>

## Configuration

The setup script writes sensible defaults. The only required value is a Gemini API key.

```bash
# Required — pipe-separate multiple keys for automatic rate-limit rotation
GEMINI_API_KEY=your_gemini_api_key_here|your_second_key_here

# Optional speech provider. Pick one.
SPEECH_PROVIDER=whisper

# Azure option
AZURE_SPEECH_KEY=your_azure_speech_key
AZURE_SPEECH_REGION=your_region

# Local Whisper option
WHISPER_COMMAND=whisper
WHISPER_MODEL_DIR=.whisper-models
WHISPER_MODEL=small
WHISPER_LANGUAGE=auto
WHISPER_DEVICE=auto
WHISPER_PYTHON=
WHISPER_CAPTURE_MODE=vad
WHISPER_RESPONSE_TARGET=both
WHISPER_MANUAL_MAX_MS=90000
WHISPER_GPU_IDLE_MS=60000
```

Speech is optional. If no provider is configured, the microphone button hides itself across the app.

<details>
<summary><b>Optional voice setup</b></summary>

You can use local Whisper for offline transcription or Azure Speech for a cloud option.

For local Whisper, `./setup.sh` handles the full setup. It creates `.venv-whisper`, installs `openai-whisper`, points `.env` at the virtual environment, creates `.whisper-models`, and verifies the Whisper CLI before the app starts. The app reads its own PCM WAV recordings directly; ffmpeg is only needed when transcribing other audio formats through the CLI fallback.

For Azure Speech, create a Speech resource in the [Azure Portal](https://portal.azure.com/), then add the key and region to `.env` with `SPEECH_PROVIDER=azure`.

</details>

## How it works

```
  Ask  ──▶  Reason  ──▶  Answer
   │          │            │
  voice or   Gemini reads   streams into the
  screenshot  it with full   overlay with code,
  capture    conversation    complexity, and a
             context         short explanation
```

1. **Ask.** Use automatic pause detection, choose manual start/stop capture in Settings, or press the DSA button to capture a coding problem.
2. **Reason.** Gemini reads the audio or image with full conversation context and works toward a precise answer.
3. **Answer.** Responses stream into a floating overlay with formatted code blocks, complexity, and a short explanation; voice answers route to chat, the overlay, or both, according to Settings.

## Capture-stealth verification

Invisibility during sharing is not an assumption — it is measured. The app photographs the screen twice (overlay shown, then hidden), crops both frames to each protected window, and folds them into a verdict: `protected`, `degraded`, `unprotected`, `uncertain`, or `unknown`. The weakest window wins, and a verdict of `protected` is only ever reported from measurement, never assumed. Run it from Settings, press `Cmd/Ctrl + Shift + K`, or let the boot check toast if anything looks wrong.

Three safeguards keep the measurement honest on real machines:

- **White underlay re-measurement.** If the desktop behind the overlays is too dark, shown and hidden frames match _and_ are near-black — indistinguishable, so the engine reports `uncertain` rather than guess. On that outcome it flashes a focusless white surface beneath the windows for one extra pass: identical bright frames prove protection; an overlay standing out against white proves a leak. Verification never depends on ambient desktop content.
- **Settled frames, confirmed verdicts.** `setContentProtection` takes effect with the next desktop composition, not when the call returns, so a single capture taken shortly after a show or hide can still contain the window. The engine samples until two consecutive frames match, re-asserts exclusion before each sample, and re-measures before believing a bad verdict: a pending composition clears, a real leak does not. Only a pass that measures `protected` is ever reported as such.
- **Bad-boot relaunch fallback.** On Windows 11, the compositor can latch a bad capture path for an entire boot: windows leak into captures no matter how often protection is re-asserted, while the same binary relaunches clean. The test suite (`node scripts/test-live.mjs`) treats `unprotected` as a bad-boot latch, relaunches once, and re-measures.

## Keyboard shortcuts

| Action             | Shortcut                      | Description                                    |
| :----------------- | :---------------------------- | :--------------------------------------------- |
| Screenshot capture | `Cmd/Ctrl + Shift + S`        | Capture the screen and analyze it with Gemini  |
| Toggle speech      | `Cmd/Ctrl + Shift + R`        | Start or stop voice recognition, if configured |
| Toggle interaction | `Cmd/Ctrl + Shift + I` or `A` | Enable or disable click-through                |
| Open chat          | `Cmd/Ctrl + Shift + C`        | Open the interactive chat window               |
| Settings           | `Cmd/Ctrl + Shift + ,`        | Open the settings panel                        |
| Clear session      | `Cmd/Ctrl + Shift + \`        | Clear conversation memory                      |
| Always on top      | `Cmd/Ctrl + Shift + T`        | Force all windows to stay on top               |
| Verify shield      | `Cmd/Ctrl + Shift + K`        | Run the capture-stealth check on demand        |

## Project status

Stealth Screen is under active development. The core is stable and improvements ship regularly.

<details open>
<summary><b>Done</b></summary>

- Stealth overlay with a draggable command bar and a click-through toggle
- Invisibility while sharing is unconditional and verified live, with no manual toggle
- Screenshot capture with direct Gemini analysis, no OCR step
- Configurable manual or VAD-driven voice capture
- Persistent local Whisper worker with optional CUDA acceleration and idle GPU release
- Configurable chat/overlay routing for streamed voice answers
- Whisper hallucination filter that drops phantom phrases on silence
- AI response window with markdown rendering and formatted code blocks
- Global shortcuts for capture, visibility, interaction, chat, and settings
- Session memory and a full chat UI
- Language picker and a DSA skill prompt
- Optional Azure Speech and local Whisper, with an auto-hiding mic button
- Multi-monitor and area capture support
- Window binding and positioning
- Settings management with disguise and stealth modes

</details>

<details>
<summary><b>Planned</b></summary>

- Multiple model backends alongside Gemini (OpenAI, Anthropic, local)
- Auto typing of code snippets into editors and IDEs
- Export of conversation history to markdown or PDF
- Deeper stealth, including process name randomization

</details>

## Troubleshooting

<details>
<summary><b>Setup issues</b></summary>

- **setup.sh will not run.** Make sure you are in the project folder (`cd stealth-screen`) and that the script is executable (`chmod +x setup.sh`). On Windows, use Git Bash.
- **Setup stops with exit code 130.** That means Ctrl+C was pressed. Run `./setup.sh` again.
- **Node or npm not found.** Install Node.js 26 LTS or newer from [nodejs.org](https://nodejs.org/), restart the terminal, and retry.

</details>

<details>
<summary><b>App issues</b></summary>

- **Electron will not start or shows a blank window on Linux.** Try `npm run dev`, and make sure X11 or XWayland is available in headless setups.
- **macOS screen capture does not work.** Grant Screen Recording permission under System Settings → Privacy and Security, then relaunch the app.
- **Windows SmartScreen blocks the app.** Click More info → Run anyway, or use `npm start` during development.
- **Microphone or voice not working.** Voice is optional. For Azure, add valid keys to `.env`. For Whisper, install `openai-whisper`, `ffmpeg`, and `sox`, then set `SPEECH_PROVIDER=whisper`.

</details>

<details>
<summary><b>Limitations</b></summary>

- **Screen-capture invisibility does not work on Linux.** The overlay stays hidden from screen shares and recordings only on **macOS** and **Windows**. This relies on Electron's `setContentProtection`, which maps to `NSWindowSharingNone` on macOS and `WDA_EXCLUDEFROMCAPTURE` on Windows. Electron provides **no equivalent on Linux** (neither X11 nor Wayland), so on Linux the call is a silent no-op and the overlay **will be visible** to anyone you screen-share with. This is a platform limitation, not a bug. As a partial workaround on Linux, share a single application window instead of your entire screen, or place the overlay on a monitor you are not sharing.

</details>

## Privacy and ethics

Stealth Screen collects no data and sends no telemetry. Processing happens locally, and your session stays on your device. Requests to the AI provider are encrypted in transit.

The app is built for learning and practice. You are responsible for following the rules of any interview you take and the policies of the companies involved.

## License

Released under the Apache License 2.0. See [LICENSE](LICENSE) for details.

## Acknowledgments

- Google Gemini for the AI reasoning
- Azure Speech and OpenAI Whisper for optional voice input
- Electron for the cross-platform desktop runtime
- [Vysper by varun-singhh](https://github.com/varun-singhh/Vysper) for UI and structure inspiration

<div align="center">

**If Stealth Screen helped you, consider giving it a star ⭐**

Built by [aishwary11](https://aishwary11.github.io)

</div>
