/** Settings window controller — manages the settings UI and persists changes via IPC. */

document.addEventListener("DOMContentLoaded", () => {
  // Get DOM elements
  const closeButton = document.getElementById("closeButton") as HTMLButtonElement | null;
  const quitButton = document.getElementById("quitButton") as HTMLButtonElement | null;
  const speechProviderSelect = document.getElementById(
    "speechProvider",
  ) as HTMLSelectElement | null;
  const azureKeyInput = document.getElementById("azureKey") as HTMLInputElement | null;
  const azureRegionInput = document.getElementById("azureRegion") as HTMLInputElement | null;
  const whisperCommandInput = document.getElementById("whisperCommand") as HTMLInputElement | null;
  const whisperModelInput = document.getElementById("whisperModel") as HTMLInputElement | null;
  const whisperLanguageInput = document.getElementById(
    "whisperLanguage",
  ) as HTMLInputElement | null;
  const whisperDeviceSelect = document.getElementById("whisperDevice") as HTMLSelectElement | null;
  const whisperCaptureModeSelect = document.getElementById(
    "whisperCaptureMode",
  ) as HTMLSelectElement | null;
  const whisperResponseTargetSelect = document.getElementById(
    "whisperResponseTarget",
  ) as HTMLSelectElement | null;
  const whisperSegmentMsInput = document.getElementById(
    "whisperSegmentMs",
  ) as HTMLInputElement | null;
  const geminiKeyInput = document.getElementById("geminiKey") as HTMLInputElement | null;
  const windowGapInput = document.getElementById("windowGap") as HTMLInputElement | null;
  const codingLanguageSelect = document.getElementById(
    "codingLanguage",
  ) as HTMLSelectElement | null;
  const activeSkillSelect = document.getElementById("activeSkill") as HTMLSelectElement | null;
  const iconGrid = document.getElementById("iconGrid") as HTMLElement | null;

  // Check if window.api exists
  if (!window.api) {
    console.error("window.api not available");
    return;
  }

  // Request current settings when window opens
  /** Request current settings from main process and populate UI. */
  const requestCurrentSettings = () => {
    if (window.electronAPI && window.electronAPI.getSettings) {
      window.electronAPI
        .getSettings()
        .then((settings: AppSettings) => {
          loadSettingsIntoUI(settings);
        })
        .catch((error) => {
          console.error("Failed to get settings:", error);
        });
    }
  };

  // Close button handler
  if (closeButton) {
    closeButton.addEventListener("click", () => {
      window.api.send("close-settings");
    });
  }

  // Capture-stealth status + manual re-check
  const stealthStatusLine = document.getElementById("stealthStatusLine");
  const runStealthBtn = document.getElementById("runStealthCheck") as HTMLButtonElement | null;

  const describeStealth = (result: StealthCheckResult | null) => {
    if (!result) return "Not checked yet this session";
    switch (result.verdict) {
      case "protected":
        return "Verified — overlays are invisible to screen capture ✓";
      case "degraded":
        return "Black-box only: overlays appear as a black rectangle in captures";
      case "unprotected":
        return "NOT protected — overlays are visible in screen shares!";
      case "uncertain":
        return result.reason || "Inconclusive — re-run the check";
      default:
        return result.reason || "Could not measure — re-run the check";
    }
  };

  const paintStealth = (result: StealthCheckResult | null) => {
    if (!stealthStatusLine) return;
    stealthStatusLine.textContent = describeStealth(result);
    stealthStatusLine.classList.remove("text-red-300", "text-accent", "text-muted");
    if (result?.verdict === "protected") {
      stealthStatusLine.classList.add("text-accent");
    } else if (result?.verdict === "unprotected" || result?.verdict === "degraded") {
      stealthStatusLine.classList.add("text-red-300");
    } else {
      stealthStatusLine.classList.add("text-muted");
    }
  };

  paintStealth(null);
  if (window.electronAPI?.getStealthStatus) {
    window.electronAPI
      .getStealthStatus()
      .then(paintStealth)
      .catch(() => {});
  }

  if (runStealthBtn && typeof window.electronAPI?.runStealthCheck === "function") {
    runStealthBtn.addEventListener("click", async () => {
      runStealthBtn.disabled = true;
      if (stealthStatusLine) {
        stealthStatusLine.textContent = "Measuring… (overlays will blink once)";
      }
      try {
        paintStealth(await window.electronAPI!.runStealthCheck!());
      } catch (error) {
        paintStealth({
          verdict: "unknown",
          reason: (error as Error).message,
          worstWindow: null,
          windows: [],
        });
      } finally {
        runStealthBtn.disabled = false;
      }
    });
  }

  // Quit button: first activation arms, a second one within 2.5s quits.
  // A single stray click (or an Enter landing on the focused button) must
  // not end a live session.
  if (quitButton) {
    const quitLabel = document.getElementById("quitLabel");
    const QUIT_ARM_MS = 2500;
    let quitArmed = false;
    let quitArmTimer: ReturnType<typeof setTimeout> | null = null;

    const disarmQuit = () => {
      quitArmed = false;
      if (quitArmTimer) {
        clearTimeout(quitArmTimer);
        quitArmTimer = null;
      }
      if (quitLabel) quitLabel.textContent = "Exit";
      quitButton.style.background = "";
    };

    quitButton.addEventListener("click", () => {
      if (!quitArmed) {
        quitArmed = true;
        if (quitLabel) quitLabel.textContent = "Confirm";
        quitButton.style.background = "rgba(239, 68, 68, 0.15)";
        quitArmTimer = setTimeout(disarmQuit, QUIT_ARM_MS);
        return;
      }
      disarmQuit();
      try {
        // Try multiple ways to quit the app
        if (window.api && window.api.send) {
          window.api.send("quit-app");
        }

        // Also try the electron API if available
        if (window.electronAPI && window.electronAPI.quit) {
          window.electronAPI.quit();
        }

        // Fallback: close the window
        window.close();
      } catch (error) {
        console.error("Error quitting app:", error);
        window.close();
      }
    });
  }

  type Field = HTMLInputElement | HTMLSelectElement | null;

  /** Set a field, falling back to the given default for empty settings. */
  const setField = (element: Field, value: unknown, fallback = "") => {
    if (element) element.value = String(value || fallback);
  };

  /** Only overwrite when the setting carries a value. */
  const setFieldIfSet = (element: Field, value: unknown) => {
    if (value && element) element.value = String(value);
  };

  // Function to load settings into UI
  const loadSettingsIntoUI = (settings: AppSettings) => {
    setFieldIfSet(speechProviderSelect, settings.speechProvider);
    // Always set the input value, even if empty, so the user sees what's
    // currently configured (including env-derived defaults). Previously
    // empty strings were skipped which left stale UI values.
    setField(azureKeyInput, settings.azureKey);
    setField(azureRegionInput, settings.azureRegion);
    setField(whisperCommandInput, settings.whisperCommand);
    setField(whisperModelInput, settings.whisperModel);
    setField(whisperLanguageInput, settings.whisperLanguage);
    setField(whisperDeviceSelect, settings.whisperDevice, "auto");
    setField(whisperCaptureModeSelect, settings.whisperCaptureMode, "vad");
    setField(whisperResponseTargetSelect, settings.whisperResponseTarget, "both");
    setField(whisperSegmentMsInput, settings.whisperSegmentMs);
    setField(geminiKeyInput, settings.geminiKey);
    setField(windowGapInput, settings.windowGap);
    // Keep JavaScript as the default language unless the user has a saved preference
    setField(codingLanguageSelect, settings.codingLanguage, "javascript");
    setFieldIfSet(activeSkillSelect, settings.activeSkill);

    // Handle icon selection
    const selectedIcon = settings.selectedIcon || settings.appIcon;
    if (selectedIcon && iconGrid) {
      iconGrid.querySelectorAll(".icon-option").forEach((option) => {
        const element = option as HTMLElement;
        element.classList.toggle("selected", element.dataset.icon === selectedIcon);
      });
    }

    updateSpeechFieldStates();
  };

  // Load settings when window opens
  window.api.receive("load-settings", (settings) => {
    loadSettingsIntoUI(settings);
  });

  // Listen for settings window shown event
  if (window.electronAPI && window.electronAPI.receive) {
    window.electronAPI.receive("settings-window-shown", () => {
      requestCurrentSettings();
    });
  }

  // Listen for coding language changes from other windows
  if (window.electronAPI && window.electronAPI.onCodingLanguageChanged) {
    window.electronAPI.onCodingLanguageChanged((_event, data) => {
      if (data && data.language && codingLanguageSelect) {
        codingLanguageSelect.value = data.language;
      }
    });
  }

  // Save settings helper function
  const saveSettings = () => {
    const settings: Record<string, string> = {};
    if (speechProviderSelect) settings.speechProvider = speechProviderSelect.value;
    if (azureKeyInput) settings.azureKey = azureKeyInput.value;
    if (azureRegionInput) settings.azureRegion = azureRegionInput.value;
    if (whisperCommandInput) settings.whisperCommand = whisperCommandInput.value;
    if (whisperModelInput) settings.whisperModel = whisperModelInput.value;
    if (whisperLanguageInput) settings.whisperLanguage = whisperLanguageInput.value;
    if (whisperDeviceSelect) settings.whisperDevice = whisperDeviceSelect.value;
    if (whisperCaptureModeSelect) settings.whisperCaptureMode = whisperCaptureModeSelect.value;
    if (whisperResponseTargetSelect)
      settings.whisperResponseTarget = whisperResponseTargetSelect.value;
    if (whisperSegmentMsInput) settings.whisperSegmentMs = whisperSegmentMsInput.value;
    if (geminiKeyInput) settings.geminiKey = geminiKeyInput.value;
    if (windowGapInput) settings.windowGap = windowGapInput.value;
    if (codingLanguageSelect) settings.codingLanguage = codingLanguageSelect.value;
    if (activeSkillSelect) settings.activeSkill = activeSkillSelect.value;

    window.api.send("save-settings", settings);
  };

  const updateSpeechFieldStates = () => {
    const provider = speechProviderSelect ? speechProviderSelect.value : "azure";

    // Show/hide provider-specific field groups instead of just disabling
    // them. This keeps the settings UI clean — only the relevant fields
    // for the selected provider are visible.
    const azureGroup = globalThis.document.getElementById("azureFields");
    const whisperGroup = globalThis.document.getElementById("whisperFields");
    const azureNote = globalThis.document.getElementById("azureFieldsNote");

    if (azureGroup) {
      azureGroup.style.display = provider === "azure" ? "" : "none";
    }
    if (whisperGroup) {
      whisperGroup.style.display = provider === "whisper" ? "" : "none";
    }
    if (azureNote) {
      azureNote.style.display = provider === "azure" ? "" : "none";
    }

    // Also toggle disabled attribute for any leftover direct field refs
    [azureKeyInput, azureRegionInput].forEach((input) => {
      if (input) input.disabled = provider !== "azure";
    });
    [
      whisperCommandInput,
      whisperModelInput,
      whisperLanguageInput,
      whisperDeviceSelect,
      whisperCaptureModeSelect,
      whisperResponseTargetSelect,
      whisperSegmentMsInput,
    ].forEach((input) => {
      if (input) input.disabled = provider !== "whisper";
    });
  };

  // Add event listeners for all inputs
  const inputs = [
    azureKeyInput,
    azureRegionInput,
    whisperCommandInput,
    whisperModelInput,
    whisperLanguageInput,
    whisperDeviceSelect,
    whisperCaptureModeSelect,
    whisperResponseTargetSelect,
    whisperSegmentMsInput,
    geminiKeyInput,
    windowGapInput,
  ];

  inputs.forEach((input) => {
    if (input) {
      input.addEventListener("change", saveSettings);
      input.addEventListener("blur", saveSettings);
    }
  });

  if (speechProviderSelect) {
    speechProviderSelect.addEventListener("change", () => {
      updateSpeechFieldStates();
      saveSettings();
    });
  }

  // Language selection handler
  if (codingLanguageSelect) {
    codingLanguageSelect.addEventListener("change", (e) => {
      const lang = (e.target as HTMLSelectElement).value;
      // use electronAPI so main broadcast is consistent
      if (window.electronAPI && window.electronAPI.saveSettings) {
        window.electronAPI.saveSettings({ codingLanguage: lang as CodingLanguage });
      } else {
        // fallback
        saveSettings();
      }
    });
  }

  // Skill selection handler
  if (activeSkillSelect) {
    activeSkillSelect.addEventListener("change", (e) => {
      saveSettings();
      // Also update the main window
      window.api.send("update-skill", (e.target as HTMLSelectElement).value);
    });
  }

  updateSpeechFieldStates();

  // Initialize icon grid with correct paths
  const initializeIconGrid = () => {
    if (!iconGrid) return;

    const icons = [
      { key: "terminal", name: "Terminal", src: "./assets/icons/terminal.png" },
      { key: "activity", name: "Activity", src: "./assets/icons/activity.png" },
      { key: "settings", name: "Settings", src: "./assets/icons/settings.png" },
    ];

    iconGrid.innerHTML = "";

    icons.forEach((icon) => {
      const iconElement = document.createElement("div");
      iconElement.className = "icon-option";
      iconElement.dataset.icon = icon.key;

      const img = document.createElement("img");
      img.src = icon.src;
      img.alt = icon.name;
      img.onload = () => {};
      img.onerror = () => {
        console.error("Failed to load icon:", icon.src);
        // Try alternative paths
        const altPaths = [
          `./assests/${icon.key}.png`,
          `./assets/icons/${icon.key}.png`,
          `./assets/${icon.key}.png`,
        ];

        let pathIndex = 0;
        const tryNextPath = () => {
          if (pathIndex < altPaths.length) {
            img.src = altPaths[pathIndex];
            pathIndex++;
          } else {
            img.style.display = "none";
            console.error("All icon paths failed for:", icon.key);
          }
        };

        img.onload = () => {};

        img.onerror = tryNextPath;
        tryNextPath();
      };

      const label = document.createElement("div");
      label.textContent = icon.name;

      iconElement.appendChild(img);
      iconElement.appendChild(label);

      // Click handler for icon selection
      iconElement.addEventListener("click", () => {
        // Remove selection from all icons
        iconGrid.querySelectorAll(".icon-option").forEach((opt) => {
          opt.classList.remove("selected");
        });

        // Add selection to clicked icon
        iconElement.classList.add("selected");

        // Save the selection - this should trigger the app icon change.
        // Invoke path (not the legacy send) so the update actually reaches
        // main and the disguise icon switches immediately.
        if (window.electronAPI?.saveSettings) {
          window.electronAPI.saveSettings({ selectedIcon: icon.key });
        } else {
          window.api.send("save-settings", { selectedIcon: icon.key });
        }

        // Show visual feedback - one-shot pulse, no timers
        iconElement.animate(
          [
            { transform: "scale(1)" },
            { transform: "scale(0.95)", offset: 0.2 },
            { transform: "scale(1)" },
          ],
          { duration: 150, easing: "ease" },
        );
      });

      iconGrid.appendChild(iconElement);
    });
  };

  // Initialize icon grid
  initializeIconGrid();

  // Request settings on load (after first paint)
  requestAnimationFrame(() => requestCurrentSettings());

  // ESC key to close
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      window.api.send("close-settings");
    }
  });
});
