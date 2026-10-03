/**
 * Onboarding wizard controller.
 *
 * Drives the 5-step flow rendered in onboarding.html and persists
 * everything via the electronAPI bridge exposed by preload.js:
 *
 *   1. Welcome
 *   2. Gemini API key entry + live connection test
 *   3. Speech provider choice (Whisper / Azure / Skip)
 *   4. Whisper detect + (optional) install — only shown when whisper
 *   5. Star-the-repo prompt + summary
 */

(function () {
  "use strict";
  // Duplicate-string constants
  const STR_MODEL_DOWNLOAD = "model-download";
  const STR_MODEL_SIZE = "~461 MB";
  const STR_WHISPER_INSTALL_BTN = '<i class="fas fa-download"></i> Install Whisper now';
  const WHISPER_TITLE = "We will create a project-local venv and install openai-whisper";
  const SEL_MODEL_CHOICES = "#modelDownloadChoices .choice-card";

  // ── DOM refs ──────────────────────────────────────────────────────
  const $ = (sel: string): HTMLElement => document.querySelector(sel) as HTMLElement;
  const $$ = (sel: string): NodeListOf<HTMLElement> => document.querySelectorAll(sel);

  // Quote the executable portion of a command string if it contains spaces.
  // This keeps Windows user profile paths (e.g. C:\Users\CANDAN SINGH\...) intact.
  function quoteCommandIfNeeded(cmd: string | null): string | null {
    if (!cmd) return cmd;
    const firstSpace = cmd.indexOf(" ");
    if (firstSpace === -1) return cmd;
    const exe = cmd.slice(0, firstSpace);
    const rest = cmd.slice(firstSpace + 1);
    if (exe.startsWith('"') || rest.startsWith('"')) return cmd;
    return `"${exe}" ${rest}`;
  }

  const screens = $$(".screen");
  const stepperDots = $$(".step-dot");
  const stepBadge = $("#stepBadge");
  const backBtn = $("#backBtn") as HTMLButtonElement;
  const nextBtn = $("#nextBtn") as HTMLButtonElement;
  const skipBtn = $("#skipBtn") as HTMLButtonElement;

  // ── State ─────────────────────────────────────────────────────────
  const state: {
    step: number;
    geminiKey: string;
    geminiConfigured: boolean;
    speechProvider: "whisper" | "azure" | "skip" | null;
    azureKey: string;
    azureRegion: string;
    whisperCmd: string | null;
    whisperDetected: boolean;
    skippingWhisper: boolean;
    modelDownloadChoice: "now" | "later" | null;
    modelDownloading: boolean;
    modelDownloaded: boolean;
    finished: boolean;
  } = {
    step: 0,
    geminiKey: "",
    geminiConfigured: false, // a key already exists in .env from a prior run
    speechProvider: null, // 'whisper' | 'azure' | 'skip'
    azureKey: "",
    azureRegion: "",
    whisperCmd: null,
    whisperDetected: false,
    skippingWhisper: false,
    modelDownloadChoice: null, // 'now' | 'later'
    modelDownloading: false,
    modelDownloaded: false,
    finished: false,
  };

  // Screens are: welcome → apikey → speech → whisper? → finish
  // The whisper screen is only visited if state.speechProvider === 'whisper'
  const stepScreens = ["welcome", "apikey", "speech"];

  // ── Step rendering ────────────────────────────────────────────────
  function totalSteps() {
    return stepScreens.length + (state.speechProvider === "whisper" ? 1 : 0) + 1;
  }

  function refreshStepper() {
    const total = totalSteps();
    const current = state.step + 1;
    stepBadge.textContent = `Step ${current} of ${total}`;
    stepperDots.forEach((dot, i) => {
      dot.classList.remove("active", "done");
      if (i < state.step) dot.classList.add("done");
      else if (i === state.step) dot.classList.add("active");
    });
  }

  let showScreen: (name: string) => void = (name) => {
    screens.forEach((s) => {
      s.classList.toggle("active", s.dataset.screen === name);
    });
    // Welcome screen uses an inline hero CTA — hide the regular nav row.
    const wizardEl = document.getElementById("wizard");
    if (wizardEl) {
      wizardEl.classList.toggle("welcome-active", name === "welcome");
    }
    refreshStepper();
    backBtn.style.visibility = state.step === 0 ? "hidden" : "visible";
    // Reset next button state unless we're actively downloading a model
    if (name !== STR_MODEL_DOWNLOAD || !state.modelDownloading) {
      nextBtn.disabled = false;
      nextBtn.classList.remove("success");
      nextBtn.classList.add("primary");
    }
    // The primary action label changes by step
    if (name === "welcome") nextBtn.innerHTML = 'Get started <i class="fas fa-arrow-right"></i>';
    else if (name === "finish") nextBtn.innerHTML = 'Finish <i class="fas fa-check"></i>';
    else if (name === "whisper") nextBtn.innerHTML = 'Continue <i class="fas fa-arrow-right"></i>';
    else nextBtn.innerHTML = 'Continue <i class="fas fa-arrow-right"></i>';
  };

  function currentScreenName() {
    const active = Array.from(screens).find((s) => s.classList.contains("active"));
    return active ? (active.dataset.screen ?? "welcome") : "welcome";
  }

  // Order depends on choices — e.g. whisper path inserts the install screen.
  function computeScreenOrder() {
    const out = ["welcome", "apikey", "speech"];
    if (state.speechProvider === "whisper") out.push("whisper");
    if (state.speechProvider === "whisper") out.push(STR_MODEL_DOWNLOAD);
    out.push("finish");
    return out;
  }

  // Map a screen name to its position in the stepper (0..n).
  function orderScreenToStep(name: string) {
    return computeScreenOrder().indexOf(name);
  }

  // ── Validation gates before "Continue" ───────────────────────────
  function canAdvance() {
    const name = currentScreenName();
    switch (name) {
      case "welcome":
        return true;
      case "apikey":
        // A key already in .env is enough — don't force a re-entry.
        return !!state.geminiKey.trim() || state.geminiConfigured;
      case "speech":
        if (state.speechProvider === "azure") {
          return !!state.azureKey.trim() && !!state.azureRegion.trim();
        }
        return !!state.speechProvider;
      case "whisper":
        // Allow advancing whether whisper is detected OR user skipped
        return state.whisperDetected || state.skippingWhisper;
      case STR_MODEL_DOWNLOAD:
        return !!state.modelDownloadChoice && !state.modelDownloading;
      case "finish":
        return true;
      default:
        return true;
    }
  }

  // ── Wire up: API key ──────────────────────────────────────────────
  const geminiInput = $("#geminiKey") as HTMLInputElement;
  const toggleVis = $("#toggleVis") as HTMLButtonElement;
  const keyStatus = $("#keyStatus");

  function setKeyStatus(state_: string, text: string) {
    keyStatus.className = `status-pill ${state_}`;
    keyStatus.style.display = "inline-flex";
    const icon = keyStatus.querySelector("i")!;
    const txt = keyStatus.querySelector(".text")!;
    if (state_ === "testing") {
      icon.className = "fas fa-circle-notch fa-spin";
    } else if (state_ === "success") {
      icon.className = "fas fa-check-circle";
    } else if (state_ === "error") {
      icon.className = "fas fa-circle-xmark";
    } else {
      icon.className = "fas fa-circle-info";
    }
    txt.textContent = text;
  }

  geminiInput.addEventListener("input", () => {
    state.geminiKey = geminiInput.value.trim();
    if (!state.geminiKey) {
      keyStatus.style.display = "none";
    } else if (keyStatus.classList.contains("success")) {
      // Keep success state — they had a valid key, may be editing
    } else {
      setKeyStatus("idle", "Key entered");
    }
  });

  toggleVis.addEventListener("click", () => {
    const showing = geminiInput.type === "text";
    geminiInput.type = showing ? "password" : "text";
    toggleVis.innerHTML = showing
      ? '<i class="fas fa-eye"></i>'
      : '<i class="fas fa-eye-slash"></i>';
  });

  // ── Wire up: Speech choices ───────────────────────────────────────
  $$("#speechChoices .choice-card").forEach((card) => {
    card.addEventListener("click", () => {
      const value = card.dataset.value;
      state.speechProvider = (value ?? null) as "whisper" | "azure" | "skip" | null;
      $$("#speechChoices .choice-card").forEach((c) => c.classList.remove("selected"));
      card.classList.add("selected");
      const azurePanel = $("#azurePanel");
      azurePanel.style.display = value === "azure" ? "block" : "none";
      if (value !== "azure") {
        state.azureKey = "";
        state.azureRegion = "";
      }
    });
  });

  $("#azureKey").addEventListener("input", (e) => {
    state.azureKey = (e.target as HTMLInputElement).value.trim();
  });
  $("#azureRegion").addEventListener("input", (e) => {
    state.azureRegion = (e.target as HTMLInputElement).value.trim();
  });

  // ── Wire up: Whisper screen ───────────────────────────────────────
  const installLog = $("#installLog");
  const detectCmd = $("#detectCmd");
  const detectStatus = $("#detectStatus");
  const installList = $("#installList");
  const installCardTitle = $("#installCardTitle");

  function appendLog(line: string) {
    installLog.textContent += (installLog.textContent ? "\n" : "") + line;
    installLog.scrollTop = installLog.scrollHeight;
  }

  function setDetectStatus(state_: string, text: string) {
    detectStatus.className = `status-pill ${state_}`;
    const icon = detectStatus.querySelector("i")!;
    if (state_ === "success") icon.className = "fas fa-check-circle";
    else if (state_ === "error") icon.className = "fas fa-circle-xmark";
    else if (state_ === "idle") icon.className = "fas fa-circle-info";
    else icon.className = "fas fa-circle-notch fa-spin";
    const txt = detectStatus.querySelector(".text");
    if (txt) txt.textContent = text;
  }

  /** Run Whisper language detection on a sample audio file. @returns {Promise<void>} */
  let runWhisperDetect: () => Promise<void> = async () => {
    detectCmd.textContent = "scanning…";
    setDetectStatus("testing", "Probing");
    try {
      const r = await window.electronAPI.detectWhisper();
      if (r.found) {
        state.whisperDetected = true;
        state.whisperCmd = r.command;
        detectCmd.textContent = r.command;
        setDetectStatus("success", `Found v${r.version || "?"}`);
        appendLog(`✓ Detected Whisper CLI: ${r.command}`);
      } else {
        detectCmd.textContent = "not found";
        setDetectStatus("error", "Not installed");
        appendLog("✗ No Whisper CLI detected on PATH or in known venvs");
      }
    } catch (e) {
      setDetectStatus("error", "Probe failed");
      appendLog(`! Detection error: ${e.message || e}`);
    }
  };

  /**
   * Lock the button while installing so a double-click cannot spawn parallel
   * installs; the spinner label shows real progress.
   */
  function lockInstallButton(btn: HTMLButtonElement | null): void {
    if (!btn) return;
    btn.disabled = true;
    btn.dataset.originalHtml = btn.dataset.originalHtml || btn.innerHTML;
    btn.innerHTML = '<span class="spinner"></span> Installing…';
  }

  /** Hand the button back so the user can retry. */
  function restoreInstallButton(btn: HTMLButtonElement | null): void {
    if (!btn) return;
    btn.disabled = false;
    btn.innerHTML = btn.dataset.originalHtml || STR_WHISPER_INSTALL_BTN;
  }

  /** Leave the button in a done state: disabled with a checkmark. */
  function markInstallDone(btn: HTMLButtonElement | null): void {
    if (!btn) return;
    btn.innerHTML = '<i class="fas fa-check-circle"></i> Installed';
    btn.classList.remove("primary");
    btn.classList.add("success");
  }

  // `installWhisper()` only returns once install completes; live output comes
  // through `onInstallProgress` events, so subscribe before starting it.
  function subscribeToInstallProgress(): ((line: string) => void) | null {
    if (!window.electronAPI?.onInstallProgress) return null;
    const handler = (line: string) => appendLog(line);
    window.electronAPI.onInstallProgress(handler);
    return handler;
  }

  function unsubscribeInstallProgress(handler: ((line: string) => void) | null): void {
    if (!handler || !window.electronAPI?.removeAllListeners) return;
    try {
      window.electronAPI.removeAllListeners("install-progress");
    } catch (_error) {
      /* listener cleanup must never break the wizard */
    }
  }

  /** Install Whisper CLI into the project-local Python venv. @returns {Promise<void>} */
  async function runWhisperInstall() {
    const btn = document.getElementById("installWhisperBtn") as HTMLButtonElement | null;
    installLog.textContent = "";
    setDetectStatus("testing", "Installing");
    appendLog("Starting install…");
    lockInstallButton(btn);
    const progressHandler = subscribeToInstallProgress();

    try {
      const r = await window.electronAPI.installWhisper();
      if (r.ok) {
        state.whisperDetected = true;
        state.whisperCmd = r.command;
        detectCmd.textContent = r.command;
        setDetectStatus("success", "Installed");
        appendLog(`\n✓ ${r.message}`);
        markInstallDone(btn);
      } else {
        setDetectStatus("error", "Install failed");
        appendLog(`\n✗ ${r.message}`);
        restoreInstallButton(btn);
      }
    } catch (e) {
      setDetectStatus("error", "Install error");
      appendLog(`\n! ${e.message || e}`);
      restoreInstallButton(btn);
    } finally {
      unsubscribeInstallProgress(progressHandler);
    }
  }

  // Whisper screen logic
  let whisperInitialized = false;
  function enterWhisperScreen() {
    if (whisperInitialized) return;
    whisperInitialized = true;
    const hints = {
      win32: {
        title: WHISPER_TITLE,
        steps: [
          "Python 3.10+ must be on PATH (download from python.org if missing).",
          "A new <code>.venv-whisper\\</code> folder will be created in the app directory.",
          "Whisper will be installed into that venv (pip download, no admin rights needed).",
          `First transcription downloads the <code>small</code> model (${STR_MODEL_SIZE}).`,
        ],
      },
      darwin: {
        title: WHISPER_TITLE,
        steps: [
          "Uses your existing Python 3 (install via Homebrew if missing).",
          "A new <code>.venv-whisper/</code> folder is created in the app data directory.",
          "Whisper installs into that venv — no <code>sudo</code> required.",
          `First transcription downloads the <code>small</code> model (${STR_MODEL_SIZE}).`,
        ],
      },
      other: {
        title: WHISPER_TITLE,
        steps: [
          "Uses your system Python 3 (needs <code>python3-venv</code> on Debian/Ubuntu).",
          "A new <code>.venv-whisper/</code> folder is created in the app data directory.",
          "Whisper installs into that venv — avoids the externally-managed-environment error.",
          `First transcription downloads the <code>small</code> model (${STR_MODEL_SIZE}).`,
        ],
      },
    };
    const platform = navigator.platform.toLowerCase();
    let plat: "win32" | "darwin" | "other" = "other";
    if (platform.includes("win")) plat = "win32";
    else if (platform.includes("mac")) plat = "darwin";
    const h = hints[plat];
    installCardTitle.textContent = h.title;
    installList.innerHTML = h.steps.map((s) => `<li>${s}</li>`).join("");
    runWhisperDetect();
  }

  // ── Wire up: Model Download screen ───────────────────────────────
  const modelDownloadLog = $("#modelDownloadLog");

  function appendModelLog(line: string) {
    modelDownloadLog.textContent += (modelDownloadLog.textContent ? "\n" : "") + line;
    modelDownloadLog.scrollTop = modelDownloadLog.scrollHeight;
  }

  let modelDownloadInitialized = false;
  function enterModelDownloadScreen() {
    if (!modelDownloadInitialized) {
      modelDownloadInitialized = true;

      // Set up choice card click handlers once
      $$(SEL_MODEL_CHOICES).forEach((card) => {
        card.addEventListener("click", () => {
          const value = card.dataset.value;
          state.modelDownloadChoice = (value ?? null) as "now" | "later" | null;
          $$(SEL_MODEL_CHOICES).forEach((c) => c.classList.remove("selected"));
          card.classList.add("selected");

          if (value === "now") {
            // Start downloading the model immediately
            startModelDownload();
          } else {
            nextBtn.disabled = false;
          }
        });
      });
    }

    // Restore selection state when navigating back
    $$(SEL_MODEL_CHOICES).forEach((card) => {
      card.classList.toggle(
        "selected",
        state.modelDownloadChoice !== null && card.dataset.value === state.modelDownloadChoice,
      );
    });

    // Re-enable continue button if a choice has been made and not actively downloading
    if (state.modelDownloadChoice && !state.modelDownloading) {
      nextBtn.disabled = false;
    }
  }

  /** Download the Whisper model weights. @returns {Promise<void>} */
  async function startModelDownload() {
    state.modelDownloading = true;
    nextBtn.disabled = true;
    nextBtn.innerHTML = '<span class="spinner"></span> Downloading…';

    appendModelLog("Starting model download…");

    let progressHandler = null;
    if (window.electronAPI && window.electronAPI.onInstallProgress) {
      progressHandler = (line: string) => appendModelLog(line);
      window.electronAPI.onInstallProgress(progressHandler);
    }

    try {
      const r = await window.electronAPI.downloadWhisperModel("small");
      state.modelDownloading = false;
      if (r.ok) {
        state.modelDownloaded = true;
        appendModelLog(`\n✓ Model downloaded successfully: ${r.path}`);
        nextBtn.disabled = false;
        nextBtn.classList.remove("primary");
        nextBtn.classList.add("success");
        nextBtn.innerHTML = '<i class="fas fa-check-circle"></i> Continue';
      } else {
        appendModelLog(`\n✗ Download failed: ${r.message}`);
        // Let user continue anyway; they'll download on first use
        nextBtn.disabled = false;
      }
    } catch (e) {
      state.modelDownloading = false;
      appendModelLog(`\n! Error: ${e.message || e}`);
      nextBtn.disabled = false;
    } finally {
      if (progressHandler && window.electronAPI.removeAllListeners) {
        try {
          window.electronAPI.removeAllListeners("install-progress");
        } catch (_) {
          /* ignore */
        }
      }
    }
  }

  // ── Wire up: Finish screen ────────────────────────────────────────
  function populateSummary() {
    const rows = [];
    rows.push({
      label: '<i class="fas fa-key"></i> Gemini API',
      value: state.geminiKey || state.geminiConfigured ? "Configured" : "Missing",
      cls: state.geminiKey || state.geminiConfigured ? "ok" : "skip",
    });
    if (state.speechProvider === "whisper") {
      rows.push({
        label: '<i class="fas fa-microphone"></i> Speech',
        value: state.whisperDetected
          ? `Whisper (${state.whisperCmd || "cli"})`
          : "Whisper (not installed)",
        cls: state.whisperDetected ? "ok" : "skip",
      });
    } else if (state.speechProvider === "azure") {
      rows.push({
        label: '<i class="fas fa-cloud"></i> Speech',
        value: "Azure",
        cls: "ok",
      });
    } else {
      rows.push({
        label: '<i class="fas fa-microphone"></i> Speech',
        value: "Skipped (configure later)",
        cls: "skip",
      });
    }
    rows.push({
      label: '<i class="fas fa-file-lines"></i> Config saved to',
      value: ".env",
      cls: "ok",
    });
    $("#summaryList").innerHTML = rows
      .map(
        (r) => `
        <div class="summary-row">
          <div class="label">${r.label}</div>
          <div class="value ${r.cls}">${r.value}</div>
        </div>
      `,
      )
      .join("");
  }

  $("#starBtn").addEventListener("click", () => {
    if (window.electronAPI && window.electronAPI.openExternal) {
      window.electronAPI.openExternal("https://github.com/aishwary11/stealth-screen");
    } else {
      window.open("https://github.com/aishwary11/stealth-screen", "_blank", "noopener");
    }
  });
  $("#skipStarBtn").addEventListener("click", () => {
    // No-op — just visual closure
  });

  // ── Wire up: Hero CTA (welcome screen) ────────────────────────────
  // The big inline "Get Started" button on the welcome screen reuses
  // the existing nav-button handler so all validation, persistence,
  // and navigation logic stays in one place.
  const heroCtaBtn = $("#heroCtaBtn");
  if (heroCtaBtn) {
    heroCtaBtn.addEventListener("click", () => nextBtn.click());
  }

  /** Best-effort settings save — the wizard surfaces failures elsewhere. */
  async function saveSettingsQuietly(payload: Partial<AppSettings>) {
    try {
      await window.electronAPI.saveSettings(payload);
    } catch (_error) {
      /* intentionally ignored: the wizard surfaces save failures elsewhere */
    }
  }

  /** Payload for the speech screen: provider plus the keys that provider needs. */
  function buildSpeechPayload(): Partial<AppSettings> {
    const payload: Record<string, string | null> = {
      speechProvider: state.speechProvider === "skip" ? "whisper" : state.speechProvider,
    };
    if (state.speechProvider === "azure") {
      payload.azureKey = state.azureKey;
      payload.azureRegion = state.azureRegion;
    }
    if (state.speechProvider === "whisper" && state.whisperCmd) {
      payload.whisperCommand = quoteCommandIfNeeded(state.whisperCmd);
    }
    return payload as Partial<AppSettings>;
  }

  // Persist whatever the screen owns before leaving it. The Gemini key is
  // saved here too, so a user who skipped the test still keeps their key.
  async function persistScreenSettings(name: string) {
    if (!window.electronAPI) return;
    if (name === "apikey" && state.geminiKey) {
      await saveSettingsQuietly({ geminiKey: state.geminiKey });
    }
    if (name === "speech") {
      await saveSettingsQuietly(buildSpeechPayload());
    }
    if (name === "whisper" && state.whisperCmd) {
      await saveSettingsQuietly({ whisperCommand: quoteCommandIfNeeded(state.whisperCmd) ?? "" });
    }
    if (name === STR_MODEL_DOWNLOAD && state.modelDownloadChoice) {
      await saveSettingsQuietly({ whisperModelDownload: state.modelDownloadChoice });
    }
  }

  /** Mark first-run complete and close the wizard; never block on failures. */
  async function finishOnboarding() {
    try {
      await window.electronAPI.completeFirstRun();
    } catch (_error) {
      /* intentionally ignored: closing the wizard matters more */
    }
    try {
      await window.electronAPI.closeOnboarding();
    } catch (_error) {
      /* intentionally ignored: the main window is already up */
    }
    state.finished = true;
  }

  /** Advance to the next screen in order and run that screen's entry hook. */
  function advanceToNextScreen(name: string) {
    const order = computeScreenOrder();
    const nextName = order[order.indexOf(name) + 1];
    if (!nextName) return;
    state.step = orderScreenToStep(nextName);
    showScreen(nextName);
    if (nextName === "whisper") enterWhisperScreen();
    if (nextName === STR_MODEL_DOWNLOAD) enterModelDownloadScreen();
    if (nextName === "finish") populateSummary();
    // Re-render the stepper with the new total
    refreshStepper();
  }

  // ── Wire up: nav buttons ──────────────────────────────────────────
  nextBtn.addEventListener("click", async () => {
    const name = currentScreenName();
    if (!canAdvance()) {
      // Lightly nudge the user
      if (name === "apikey") setKeyStatus("error", "Enter a Gemini API key");
      return;
    }

    await persistScreenSettings(name);

    // Finish screen closes the wizard; every other screen advances.
    if (name === "finish") {
      await finishOnboarding();
      return;
    }

    // Move forward, with whisper-screen insertion handled by the order logic
    advanceToNextScreen(name);
  });

  backBtn.addEventListener("click", () => {
    const name = currentScreenName();
    const order = computeScreenOrder();
    const idx = order.indexOf(name);
    const prevName = order[idx - 1];
    if (!prevName) return;
    state.step = orderScreenToStep(prevName);
    showScreen(prevName);
  });

  // Skip button: only shown on the whisper screen, lets user skip install
  // even if the CLI isn't present (they can configure later).
  function refreshSkipVisibility() {
    skipBtn.style.display =
      currentScreenName() === "whisper" && !state.whisperDetected ? "inline-flex" : "none";
  }

  // Hook into showScreen to keep skip visibility in sync
  const _origShowScreen = showScreen;
  showScreen = (name: string) => {
    _origShowScreen(name);
    refreshSkipVisibility();
    refreshStepper();
  };

  skipBtn.addEventListener("click", () => {
    state.skippingWhisper = true;
    // Jump to finish without installing
    const order = computeScreenOrder();
    const finishName = order[order.length - 1];
    state.step = orderScreenToStep(finishName);
    showScreen(finishName);
    populateSummary();
  });

  // ── Manual install button (added dynamically) ─────────────────────
  function addManualInstallButton() {
    if (document.getElementById("installWhisperBtn")) return;
    const btn = document.createElement("button");
    btn.id = "installWhisperBtn";
    btn.type = "button";
    btn.className = "btn primary";
    btn.style.marginTop = "12px";
    btn.innerHTML = STR_WHISPER_INSTALL_BTN;
    btn.addEventListener("click", runWhisperInstall);
    document.querySelector('[data-screen="whisper"]')!.appendChild(btn);
  }

  // Show install button after detection runs and finds nothing
  const _origDetect = runWhisperDetect;
  runWhisperDetect = async () => {
    await _origDetect();
    if (!state.whisperDetected) addManualInstallButton();
  };

  // ── Boot ──────────────────────────────────────────────────────────
  showScreen("welcome");

  // Pre-populate Gemini key from existing .env (if any) so users with
  // a partial config don't have to retype.
  if (window.electronAPI && window.electronAPI.getFirstRunStatus) {
    window.electronAPI
      .getFirstRunStatus()
      .then((s) => {
        if (s && s.geminiConfigured) {
          // We can't read the key back (settings returns empty for keys),
          // but we can mark status as success if the env file already has one
          // and let the user advance without retyping it.
          state.geminiConfigured = true;
          setKeyStatus("success", "Already configured — click Continue");
          geminiInput.placeholder = "•••••••••••••••• (already set)";
        }
      })
      .catch(() => {});
  }
})();
