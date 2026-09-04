const SKILL_NAME_DATA_SCIENCE = 'data-science';
const SKILL_LABEL_DATA_SCIENCE = 'Data Science';
const SKILL_NAME_SYSTEM_DESIGN = 'system-design';
const SKILL_LABEL_SYSTEM_DESIGN = 'System Design';

const STATUS_INTERACTIVE = 'interactive';
const STATUS_NON_INTERACTIVE = 'non-interactive';
const SKILL_DEVOPS_KEY = 'devops';
const SKILL_DEVOPS_LABEL = 'DevOps';


/** Main overlay toolbar — handles skill switching, mic recording, settings, and shortcuts display. */
class MainWindowUI {
    skillIndicator = null;
    micButton = null;
    isRecording = false;
    speechAvailable = false;
    _popoverHideTimeout = null;
    _audioContext = null;
    _mediaStream = null;
    _scriptNode = null;
    _captureInterval = null;
    availableSkills = ['dsa'];
    isInteractive = true;
    isHidden = false;
    currentSkill = 'dsa';
    statusDot = null;

    /** Initialize the toolbar: set up elements, event listeners, and load state. @returns {Promise<void>} */
    async init() {
        try {
            this.setupElements();
            this.setupEventListeners();

            // Load current skill from settings
            await this.loadCurrentSkill();

            // Load current interaction state
            await this.loadCurrentInteractionState();

            // Fetch speech availability
            await this.loadSpeechAvailability();

            this.updateSkillIndicator();
            this.updateAllElementStates(); // Update all elements with current state
            // resizeWindowToContent disabled


            // Notify the main process that the overlay renderer is ready
            // so it can push the latest speech availability state.
            if (window.electronAPI?.notifyMainWindowReady) {
                window.electronAPI.notifyMainWindowReady();
            }

        } catch (error) {
        }
    }

    /** Load the currently active skill from settings and update the UI. @returns {Promise<void>} */
    async loadCurrentSkill() {
        try {
            if (window.electronAPI?.getSettings) {
                const settings = await window.electronAPI.getSettings();
                if (settings?.activeSkill) {
                    this.currentSkill = settings.activeSkill;
                }
            }
        } catch (error) {
        }
    }

    /** Load the current interaction mode (interactive vs stealth) and update the UI. @returns {Promise<void>} */
    async loadCurrentInteractionState() {
        try {
            // Request current interaction state from main process
            if (window.electronAPI?.getWindowStats) {
                const stats = await window.electronAPI.getWindowStats();
                if (stats && typeof stats.isInteractive === 'boolean') {
                    this.isInteractive = stats.isInteractive;
                }
            }
        } catch (error) {
            // If we can't get the state, assume non-interactive (safer default)
            this.isInteractive = true;
        }
    }

    /** Query and display speech recognition availability. @returns {Promise<void>} */
    async loadSpeechAvailability() {
        try {
            if (window.electronAPI?.getSpeechAvailability) {
                this.speechAvailable = await window.electronAPI.getSpeechAvailability();
                this.applyMicVisibility();
            }
        } catch (error) {
            this.speechAvailable = false;
            this.applyMicVisibility();
        }
    }

    applyMicVisibility() {
        if (this.micButton) {
            if (this.speechAvailable) {
                this.micButton.style.display = '';
            } else {
                this.micButton.style.display = 'none';
            }
            // Resize to reflect layout change
            // resizeWindowToContent disabled — window stays at fixed width
        }
    }

    updateAllElementStates() {
        // Update all interactive elements with current state
        this.updateStatusDot();
        this.updateSkillIndicatorState();
        this.updateMicButtonState();
        this.updateSettingsIndicatorState();
    }

    updateStatusDot() {
        if (this.statusDot) {

            // Remove both classes first
            this.statusDot.classList.remove(STATUS_INTERACTIVE, STATUS_NON_INTERACTIVE);

            // Add the appropriate class
            if (this.isInteractive) {
                this.statusDot.classList.add(STATUS_INTERACTIVE);
            } else {
                this.statusDot.classList.add(STATUS_NON_INTERACTIVE);
            }

        } else {
        }
    }

    updateSkillIndicatorState() {
        if (this.skillIndicator) {
            // Remove both classes first
            this.skillIndicator.classList.remove(STATUS_INTERACTIVE, STATUS_NON_INTERACTIVE);

            // Add the appropriate class
            if (this.isInteractive) {
                this.skillIndicator.classList.add(STATUS_INTERACTIVE);
            } else {
                this.skillIndicator.classList.add(STATUS_NON_INTERACTIVE);
            }

        }
    }

    updateMicButtonState() {
        if (this.micButton) {
            // Also hide when unavailable
            this.applyMicVisibility();
            // Remove both classes first
            this.micButton.classList.remove(STATUS_INTERACTIVE, STATUS_NON_INTERACTIVE);

            // Add the appropriate class
            if (this.isInteractive) {
                this.micButton.classList.add(STATUS_INTERACTIVE);
            } else {
                this.micButton.classList.add(STATUS_NON_INTERACTIVE);
            }

            // Update button state
            this.micButton.disabled = !this.isInteractive;

        }
    }

    updateSettingsIndicatorState() {
        if (this.settingsIndicator) {
            // Remove both classes first
            this.settingsIndicator.classList.remove(STATUS_INTERACTIVE, STATUS_NON_INTERACTIVE);

            // Add the appropriate class
            if (this.isInteractive) {
                this.settingsIndicator.classList.add(STATUS_INTERACTIVE);
            } else {
                this.settingsIndicator.classList.add(STATUS_NON_INTERACTIVE);
            }

        } else {
        }
    }

    resizeWindowToContent() {
        // Wait for layout to settle before measuring (rAF fires after layout)
        requestAnimationFrame(() => requestAnimationFrame(() => {
            const commandTab = document.querySelector('.toolbar');
            if (commandTab && window.electronAPI?.resizeWindow) {
                const rect = commandTab.getBoundingClientRect();
                const width = Math.ceil(rect.width);
                let height = Math.ceil(rect.height);

                // If shortcuts popover is visible, extend height to fit it
                if (this.shortcutsPopover?.classList.contains('is-open')) {
                    const popRect = this.shortcutsPopover.getBoundingClientRect();
                    // popover is positioned below the bar (top:36px), add that plus its height and a small margin
                    height = Math.max(height, Math.ceil(36 + popRect.height + 8));
                }


                window.electronAPI.resizeWindow(width, height);
            }
        }));
    }

    setupElements() {
        this.statusDot = document.getElementById('statusDot');
        this.skillIndicator = document.getElementById('skillIndicator');
        this.settingsIndicator = document.getElementById('settingsIndicator'); // Optional
        this.micButton = document.getElementById('micButton');
        this.infoButton = document.getElementById('infoButton');
        this.shortcutsPopover = document.getElementById('shortcutsPopover');

        // NEW: Screenshot button is the first .tb without id
        const commandItems = document.querySelectorAll('.tb');
        this.screenshotButton = commandItems?.[0] ?? null;

        if (!this.statusDot || !this.skillIndicator || !this.micButton || !this.screenshotButton) {
            throw new Error('Required UI elements not found');
        }

        // Screenshot click handler — always works, even in non-interactive mode
        this.screenshotButton.addEventListener('click', (e) => {
            e.stopPropagation();
            const lang = this.languageSelect?.value || 'javascript';
            if (window.electronAPI?.takeScreenshotWithLang) {
                window.electronAPI.takeScreenshotWithLang(lang);
            } else if (window.electronAPI?.takeScreenshot) {
                window.electronAPI.takeScreenshot();
            }
        });


        // Check for required elements (settingsIndicator is optional)
        if (this.settingsIndicator) {
            this.settingsIndicator.addEventListener('click', () => {
                if (this.isInteractive) {
                    this.showSettingsMenu();
                }
            });
        }

        // Add click handler for microphone
        this.micButton.addEventListener('click', async () => {
            if (this.isInteractive && this.speechAvailable) {
                try {
                    if (this.isRecording) {
                        await window.electronAPI.stopSpeechRecognition();
                    } else {
                        await window.electronAPI.startSpeechRecognition();
                    }
                } catch (error) {
                    this.isRecording = false;
                    this.updateMicButtonState();
                }
            } else if (this.isInteractive && !this.speechAvailable) {
                this.loadSpeechAvailability();
            }
        });

        // Language dropdown
        this.languageSelect = document.getElementById('codingLanguage');
        if (this.languageSelect) {
            // Default to JavaScript unless a saved preference exists
            this.languageSelect.value = 'javascript';

            // Initialize with current setting
            if (window.electronAPI?.getSettings) {
                window.electronAPI.getSettings().then(settings => {
                    if (settings?.codingLanguage) {
                        this.languageSelect.value = settings.codingLanguage;
                    } else {
                        this.languageSelect.value = 'javascript';
                        window.electronAPI.saveSettings({ codingLanguage: 'javascript' });
                    }
                }).catch(() => {
                    this.languageSelect.value = 'javascript';
                });
            }

            this.languageSelect.addEventListener('change', (e) => {
                const lang = e.target.value;
                if (window.electronAPI?.saveSettings) {
                    window.electronAPI.saveSettings({ codingLanguage: lang });
                }
                // Resize after the layout settles (rAF fires post-layout)
                requestAnimationFrame(() => {
                    const commandTab = document.querySelector('.toolbar');
                    if (commandTab && window.electronAPI?.resizeWindow) {
                        const rect = commandTab.getBoundingClientRect();
                        window.electronAPI.resizeWindow(Math.ceil(rect.width), Math.ceil(rect.height));
                    }
                });
            });
        }

        // Info button / shortcuts popover
        if (this.infoButton && this.shortcutsPopover) {
            this.infoButton.addEventListener('click', (e) => {
                if (!this.isInteractive) return;
                e.stopPropagation();
                this.toggleShortcutsPopover();
            });

            // Hover to show
            this.infoButton.addEventListener('mouseenter', () => {
                if (!this.isInteractive) return;
                this.showShortcutsPopover();
            });
            // Queue hide when leaving the button
            this.infoButton.addEventListener('mouseleave', () => this.queueHideShortcutsPopover());

            // Keep open when hovering popover
            this.shortcutsPopover.addEventListener('mouseenter', () => {
                if (this._popoverHideTimeout) {
                    clearTimeout(this._popoverHideTimeout);
                    this._popoverHideTimeout = null;
                }
            });
            // Hide after a small delay when leaving popover
            this.shortcutsPopover.addEventListener('mouseleave', () => this.queueHideShortcutsPopover());

            // Close on outside click
            document.addEventListener('click', (e) => {
                if (!this.shortcutsPopover) return;
                const isClickInside = this.shortcutsPopover.contains(e.target) || this.infoButton.contains(e.target);
                if (!isClickInside && this.shortcutsPopover.classList.contains('is-open')) {
                    this.hideShortcutsPopover();
                }
            });

            // Close on Escape
            document.addEventListener('keydown', (e) => {
                if (e.key === 'Escape' && this.shortcutsPopover?.classList.contains('is-open')) {
                    this.hideShortcutsPopover();
                }
            });
        }

        // Exit button — quits the entire app
        const exitButton = document.getElementById('exitButton');
        if (exitButton) {
            exitButton.addEventListener('click', () => {
                if (window.electronAPI?.quit) {
                    window.electronAPI.quit();
                } else if (window.api?.send) {
                    window.api.send('quit-app');
                }
            });
        }

    }

    setupEventListeners() {
        if (window.electronAPI) {
            // Fix interaction mode change listener
            window.electronAPI.onInteractionModeChanged((event, interactive) => {
                this.handleInteractionModeChanged(interactive);
            });

            window.electronAPI.onRecordingStarted(() => {
                this.handleRecordingStarted();
            });

            window.electronAPI.onRecordingStopped(() => {
                this.handleRecordingStopped();
            });

            window.electronAPI.onSkillChanged((event, data) => {
                if (data?.skill) {
                    this.handleSkillChanged(data);
                }
            });

            window.electronAPI.onSpeechAvailability((event, data) => {
                this.speechAvailable = !!(data?.available);
                this.applyMicVisibility();
            });

            // Listen for coding language changes from other windows
            window.electronAPI.onCodingLanguageChanged((event, data) => {
                // avoid clobbering if same value
                if (data?.language && this.languageSelect && this.languageSelect.value !== data.language) {
                    this.languageSelect.value = data.language;
                }
            });

            // Listen for main window shown event to refresh speech availability
            window.electronAPI.onMainWindowShown(() => {
                this.loadSpeechAvailability();
            });

            // Global keyboard shortcuts
            document.addEventListener('keydown', (e) => {
                if (e.ctrlKey && e.shiftKey && e.key === 'R' && this.isInteractive) {
                    e.preventDefault();
                    if (!this.speechAvailable) return; // guard when unavailable
                    if (this.isRecording) {
                        window.electronAPI.stopSpeechRecognition();
                    } else {
                        window.electronAPI.startSpeechRecognition();
                    }
                }
            });
        }

        // Also listen via the api interface for backup
        if (window.api) {

            window.api.receive('interaction-mode-changed', (interactive) => {
                this.handleInteractionModeChanged(interactive);
            });

            window.api.receive('skill-updated', (data) => {
                if (data?.skill) {
                    this.handleSkillChanged(data);
                } else if (typeof data === 'string') {
                    // Handle case where skill is passed directly as string
                    this.handleSkillChanged({ skill: data });
                } else {
                }
            });

            // Listen for skill updates from settings window
            window.api.receive('update-skill', (skill) => {
                this.handleSkillChanged({ skill: skill });
            });
        } else {
        }

        // Keyboard shortcuts
        this.setupKeyboardShortcuts();

        // Settings shortcut
        this.setupSettingsShortcut();
    }

    handleLLMResponse(data) {
        const skill = data.skill || data.metadata?.skill || 'General';
        const skillNames = {
            'dsa': 'DSA',
            'capture': 'CAPTURE',
            'behavioral': 'Behavioral',
            'sales': 'Sales',
            'presentation': 'Presentation',
            [SKILL_NAME_DATA_SCIENCE]: SKILL_LABEL_DATA_SCIENCE,
            'programming': 'Programming',
            [SKILL_DEVOPS_KEY]: SKILL_DEVOPS_LABEL,
            [SKILL_NAME_SYSTEM_DESIGN]: SKILL_LABEL_SYSTEM_DESIGN,
            'negotiation': 'Negotiation'
        };

        const displaySkill = skillNames[skill] || skill.toUpperCase();

    }

    handleLLMError(data) {
    }

    setupKeyboardShortcuts() {
        document.addEventListener('keydown', (e) => {
            if (e.metaKey && e.key === '\\') {
                this.isHidden = !this.isHidden;
                if (this.isHidden) {
                    this.showHiddenIndicator();
                }
            }

            // Handle Cmd + Arrow keys based on interaction mode
            if (e.metaKey && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
                e.preventDefault();

                if (this.isInteractive) {
                    // Interactive mode: Cmd + Up/Down for skill navigation
                    if (e.key === 'ArrowUp') {
                        this.navigateSkill(-1); // Previous skill
                    } else if (e.key === 'ArrowDown') {
                        this.navigateSkill(1); // Next skill
                    }
                    // Left/Right arrows do nothing in interactive mode
                } else {
                    // Non-interactive mode: Cmd + Arrow keys for window movement
                    this.moveWindow(e.key);
                }
            }

            // Alt+A is handled globally by the main process
            // No need to handle it here since it needs to work even when windows are non-interactive
        });
    }

    handleInteractionModeChanged(interactive) {

        // Update the internal state
        this.isInteractive = interactive;

        // Update all UI elements to reflect the new state
        this.updateAllElementStates();

        // Auto-hide popover when leaving interactive mode
        if (!this.isInteractive && this.shortcutsPopover && this.shortcutsPopover.style.display !== 'none') {
            this.hideShortcutsPopover();
        }

        // Update skill indicator tooltip
        this.updateSkillIndicator();

    }

    handleSkillChanged(data) {
        const oldSkill = this.currentSkill;
        this.currentSkill = data.skill;


        this.updateSkillIndicator();

    }

    handleSkillActivated(skillName) {
        this.currentSkill = skillName;
        this.updateSkillIndicator();

    }

    handleScreenshotRequest() {
    }

    handleRecordingStarted() {
        this.isRecording = true;
        if (this.micButton) {
            this.micButton.classList.add('recording');
        }
        // On Windows and macOS, Whisper audio is captured here in the renderer
        // (Web Audio API) rather than the main process: Windows lacks sox/rec/
        // arecord, and macOS avoids an unbundled Homebrew `sox`. Must match the
        // main process's useRendererCapture gate (speech.service.js). Linux uses
        // the native recorder. navigator.userAgentData is preferred when present
        // since navigator.platform is deprecated.
        const platform = (typeof navigator !== 'undefined' &&
            ((navigator.userAgentData?.platform) ||
                navigator.platform || '')).toLowerCase();
        const useRendererCapture = platform.includes('win') || platform.includes('mac');
        if (useRendererCapture) {
            this._startRendererAudioCapture();
        }
    }

    handleRecordingStopped() {
        this.isRecording = false;
        if (this.micButton) {
            this.micButton.classList.remove('recording');
        }
        this._stopRendererAudioCapture();
    }

    /**
     * Capture microphone audio in the renderer using the Web Audio API.
     * This is used for Whisper on Windows where node-record-lpcm16's sox/rec
     * dependencies are unavailable.
     */
    async _startRendererAudioCapture() {
        try {
            this._stopRendererAudioCapture();

            const stream = await navigator.mediaDevices.getUserMedia({
                audio: {
                    echoCancellation: true,
                    noiseSuppression: true,
                    autoGainControl: true,
                    sampleRate: { ideal: 16000 }
                }
            });
            this._mediaStream = stream;

            const audioContext = new (window.AudioContext || window.webkitAudioContext)({
                sampleRate: 16000
            });
            this._audioContext = audioContext;

            const source = audioContext.createMediaStreamSource(stream);
            const bufferSize = 4096;
            const scriptNode = audioContext.createScriptProcessor(bufferSize, 1, 1);
            this._scriptNode = scriptNode;

            scriptNode.onaudioprocess = (event) => {
                if (!this.isRecording || !window.electronAPI?.sendAudioChunk) {
                    return;
                }
                const inputData = event.inputBuffer.getChannelData(0);
                const pcm16 = new Int16Array(inputData.length);
                for (let i = 0; i < inputData.length; i++) {
                    const s = Math.max(-1, Math.min(1, inputData[i]));
                    pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
                }
                window.electronAPI.sendAudioChunk(pcm16.buffer);
            };

            source.connect(scriptNode);
            scriptNode.connect(audioContext.destination);

        } catch (error) {
            // Notify main process so it can stop the recording state
            try {
                await window.electronAPI.stopSpeechRecognition();
            } catch (error) {
            }
        }
    }

    _stopRendererAudioCapture() {
        try {
            if (this._scriptNode) {
                this._scriptNode.disconnect();
                this._scriptNode.onaudioprocess = null;
                this._scriptNode = null;
            }
            if (this._mediaStream) {
                this._mediaStream.getTracks().forEach((track) => track.stop());
                this._mediaStream = null;
            }
            if (this._audioContext) {
                this._audioContext.close().catch(() => { });
                this._audioContext = null;
            }
            if (this._captureInterval) {
                clearInterval(this._captureInterval);
                this._captureInterval = null;
            }
        } catch (error) {
        }
    }

    updateSkillIndicator() {
        const skillNames = {
            'dsa': 'DSA',
            'capture': 'CAPTURE',
            'behavioral': 'Behavioral',
            'sales': 'Sales',
            'presentation': 'Presentation',
            [SKILL_NAME_DATA_SCIENCE]: SKILL_LABEL_DATA_SCIENCE,
            'programming': 'Programming',
            [SKILL_DEVOPS_KEY]: SKILL_DEVOPS_LABEL,
            [SKILL_NAME_SYSTEM_DESIGN]: SKILL_LABEL_SYSTEM_DESIGN,
            'negotiation': 'Negotiation'
        };


        if (!this.skillIndicator) {
            return;
        }

        const skillName = skillNames[this.currentSkill] || this.currentSkill.toUpperCase();
        const skillSpan = this.skillIndicator.querySelector('span');


        if (skillSpan) {
            const oldText = skillSpan.textContent;
            skillSpan.textContent = skillName;

            const tooltip = this.isInteractive ?
                `${skillName} - Use ⌘↑/↓ to navigate skills` :
                `${skillName} - Enable interactive mode (Alt+A) to navigate`;
            this.skillIndicator.title = tooltip;

            // Add visual feedback for skill change
            this.animateSkillChange();

        } else {
        }
    }

    animateSkillChange() {
        if (this.skillIndicator) {
            // One-shot scale pulse via Web Animations API - no timers
            this.skillIndicator.animate(
                [{ transform: 'scale(1)' }, { transform: 'scale(1.1)', offset: 0.2 }, { transform: 'scale(1)' }],
                { duration: 250, easing: 'ease' },
            );
        }
    }

    navigateSkill(direction) {

        if (!this.isInteractive) {
            return;
        }

        const currentIndex = this.availableSkills.indexOf(this.currentSkill);
        if (currentIndex === -1) {
            return;
        }

        // Calculate new index with wrapping
        let newIndex = currentIndex + direction;
        if (newIndex >= this.availableSkills.length) {
            newIndex = 0; // Wrap to beginning
        } else if (newIndex < 0) {
            newIndex = this.availableSkills.length - 1; // Wrap to end
        }

        const newSkill = this.availableSkills[newIndex];

        // Update skill locally and notify main process
        this.currentSkill = newSkill;
        this.updateSkillIndicator();

        // Save the skill change via IPC
        if (window.electronAPI?.updateActiveSkill) {
            window.electronAPI.updateActiveSkill(newSkill).then(() => {
            }).catch(error => {
            });
        }

        // Show visual feedback
        this.showSkillChangeNotification(newSkill, direction);
    }

    showSkillChangeNotification(skill, direction) {
        const skillNames = {
            'dsa': 'DSA',
            'capture': 'CAPTURE',
            'behavioral': 'Behavioral',
            'sales': 'Sales',
            'presentation': 'Presentation',
            [SKILL_NAME_DATA_SCIENCE]: SKILL_LABEL_DATA_SCIENCE,
            'programming': 'Programming',
            [SKILL_DEVOPS_KEY]: SKILL_DEVOPS_LABEL,
            [SKILL_NAME_SYSTEM_DESIGN]: SKILL_LABEL_SYSTEM_DESIGN,
            'negotiation': 'Negotiation'
        };

        const displayName = skillNames[skill] || skill.toUpperCase();
        const arrow = direction > 0 ? '↓' : '↑';

        // Create temporary notification
        const notification = document.createElement('div');
        notification.className = 'skill-change-notification';
        notification.innerHTML = `${arrow} ${displayName}`;
        notification.style.cssText = `
            position: fixed;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%);
            background: rgba(0, 0, 0, 0.8);
            color: white;
            padding: 8px 16px;
            border-radius: 6px;
            font-size: 14px;
            font-weight: 600;
            z-index: 1000;
            opacity: 0;
            transition: opacity 0.2s ease;
        `;

        document.body.appendChild(notification);

        // Fade in, hold, fade out, then remove - Web Animations API, no timers
        notification.animate(
            [
                { opacity: 0 },
                { opacity: 1, offset: 0.08 },
                { opacity: 1, offset: 0.85 },
                { opacity: 0 },
            ],
            { duration: 1200, easing: 'ease', fill: 'forwards' },
        ).finished.then(() => notification.remove());
    }

    showHiddenIndicator() {
        const indicator = document.querySelector('.hidden-indicator');
        if (indicator) {
            indicator.classList.add('show');
            // Fade in, hold ~2.8s, fade out, then clear the state - no timers
            indicator.animate(
                [
                    { opacity: 0 },
                    { opacity: 1, offset: 0.06 },
                    { opacity: 1, offset: 0.92 },
                    { opacity: 0 },
                ],
                { duration: 3000, easing: 'ease', fill: 'forwards' },
            ).finished.then(() => indicator.classList.remove('show'));
        }
    }

    toggleInteractiveMode() {
        this.isInteractive = !this.isInteractive;
        this.updateAllElementStates();

    }

    moveWindow(direction) {
        const moveDistance = 20;

        if (window.electronAPI?.moveWindow) {
            let deltaX = 0;
            let deltaY = 0;

            switch (direction) {
                case 'ArrowUp':
                    deltaY = -moveDistance;
                    break;
                case 'ArrowDown':
                    deltaY = moveDistance;
                    break;
                case 'ArrowLeft':
                    deltaX = -moveDistance;
                    break;
                case 'ArrowRight':
                    deltaX = moveDistance;
                    break;
                default:
                    break;
            }

            window.electronAPI.moveWindow(deltaX, deltaY);
        } else {
        }
    }

    showNotification(message, type = 'info') {
        const notification = document.createElement('div');
        let backgroundClass = 'bg-blue-600';

        if (type === 'error') {
            backgroundClass = 'bg-red-600';
        } else if (type === 'success') {
            backgroundClass = 'bg-green-600';
        }

        notification.className = `fixed top-4 right-4 p-4 rounded-lg text-white z-50 ${backgroundClass}`;
        notification.textContent = message;

        document.body.appendChild(notification);

        // Fade out at the tail end, then remove - Web Animations API, no timers
        notification.animate(
            [{ opacity: 1 }, { opacity: 1, offset: 0.95 }, { opacity: 0 }],
            { duration: 5000, easing: 'ease', fill: 'forwards' },
        ).finished.then(() => notification.remove());

    }

    async showGeminiConfig() {
        try {
            const status = await window.electronAPI.getGeminiStatus();
            const modal = this.createGeminiConfigModal(status);
            document.body.appendChild(modal);

        } catch (error) {
            this.showNotification('Failed to load Gemini configuration', 'error');
        }
    }

    createGeminiConfigModal(status) {
        const modal = document.createElement('div');
        modal.className = 'fixed inset-0 bg-black bg-opacity-75 flex items-center justify-center z-50';
        modal.innerHTML = `
            <div class="bg-gray-900 text-white p-6 rounded-lg max-w-md w-full">
                <div class="flex justify-between items-center mb-4">
                    <h2 class="text-xl font-bold">🤖 Gemini Flash 1.5 Configuration</h2>
                    <button class="text-gray-400 hover:text-white" onclick="this.closest('.fixed').remove()">✕</button>
                </div>

                <div class="mb-4 p-3 rounded ${status.hasApiKey ? 'bg-green-900' : 'bg-red-900'}">
                    <p><strong>Status:</strong> ${status.hasApiKey ? 'Configured' : 'Not Configured'}</p>
                    <p><strong>Model:</strong> ${status.model}</p>
                </div>

                <div class="mb-4">
                    <label class="block text-sm font-medium mb-2">API Key:</label>
                    <input type="password" id="geminiApiKey" placeholder="Enter your Gemini API key"
                           class="w-full p-2 bg-gray-800 border border-gray-600 rounded text-white">
                    <p class="text-xs text-gray-400 mt-1">
                        Get your API key from: <a href="https://aistudio.google.com/app/apikey" target="_blank" class="text-blue-400">Google AI Studio</a>
                    </p>
                </div>

                <div class="flex space-x-2">
                    <button onclick="mainWindowUI.configureGemini()" class="flex-1 bg-blue-600 hover:bg-blue-700 px-4 py-2 rounded">
                        Configure
                    </button>
                    <button onclick="mainWindowUI.testGeminiConnection()" class="flex-1 bg-green-600 hover:bg-green-700 px-4 py-2 rounded">
                        Test Connection
                    </button>
                </div>

                <div class="mt-4 text-center">
                    <button class="bg-gray-600 hover:bg-gray-700 px-4 py-2 rounded" onclick="this.closest('.fixed').remove()">
                        Close
                    </button>
                </div>
            </div>
        `;
        return modal;
    }

    async configureGemini() {
        const apiKey = document.getElementById('geminiApiKey')?.value?.trim();
        if (!apiKey) {
            this.showNotification('Please enter an API key', 'error');
            return;
        }

        try {
            const result = await window.electronAPI.setGeminiApiKey(apiKey);
            if (result.success) {
                this.showNotification('Gemini API key configured successfully!', 'success');
                document.querySelector('.fixed')?.remove();
            } else {
                this.showNotification(`Configuration failed: ${result.error}`, 'error');
            }
        } catch (error) {
            this.showNotification(`Error: ${error.message}`, 'error');
        }
    }

    async testGeminiConnection() {
        try {
            const result = await window.electronAPI.testGeminiConnection();
            if (result.success) {
                this.showNotification('Gemini connection test successful!', 'success');
            } else {
                this.showNotification(`Connection test failed: ${result.error}`, 'error');
            }
        } catch (error) {
            this.showNotification(`Error: ${error.message}`, 'error');
        }
    }

    setupSettingsShortcut() {
        document.addEventListener('keydown', (e) => {
            if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === ',') {
                e.preventDefault();
                this.openSettings();
            }
        });
    }

    openSettings() {
        try {
            if (window.electronAPI?.showSettings) {
                window.electronAPI.showSettings();
            } else {
                return;
            }

            if (this.settingsIndicator) {
                // One-shot scale pulse via Web Animations API - no timers
                this.settingsIndicator.animate(
                    [{ transform: 'scale(1)' }, { transform: 'scale(1.1)', offset: 0.2 }, { transform: 'scale(1)' }],
                    { duration: 250, easing: 'ease' },
                );
            }

        } catch (error) {
            this.showNotification('Failed to open settings', 'error');
        }
    }

    showSettingsMenu() {
        const menu = document.createElement('div');
        menu.className = 'settings-menu';
        menu.style.cssText = `
            position: absolute;
            right: 10px;
            top: 35px;
            background: rgba(0, 0, 0, 0.8);
            backdrop-filter: blur(20px);
            border-radius: 8px;
            border: 1px solid rgba(255, 255, 255, 0.15);
            padding: 8px 0;
            min-width: 150px;
            z-index: 1000;
        `;

        const settingsOption = this.createMenuItem('Settings', 'fa-cog', () => {
            this.openSettings();
            menu.remove();
        });

        const quitOption = this.createMenuItem('Quit Stealth Screen', 'fa-power-off', () => {
            if (window.electronAPI?.quit) {
                window.electronAPI.quit();
            }
        });

        menu.appendChild(settingsOption);
        menu.appendChild(this.createMenuSeparator());
        menu.appendChild(quitOption);

        const closeMenu = (e) => {
            if (!menu.contains(e.target) && !this.settingsIndicator?.contains(e.target)) {
                menu.remove();
                document.removeEventListener('click', closeMenu);
            }
        };
        document.addEventListener('click', closeMenu);

        document.body.appendChild(menu);
    }

    createMenuItem(text, iconClass, onClick) {
        const item = document.createElement('div');
        item.style.cssText = `
            padding: 8px 16px;
            color: rgba(255, 255, 255, 0.9);
            font-size: 13px;
            display: flex;
            align-items: center;
            gap: 8px;
            transition: background 0.2s ease;
        `;
        item.innerHTML = `<i class="fas ${iconClass}"></i>${text}`;
        item.addEventListener('mouseover', () => {
            item.style.background = 'rgba(255, 255, 255, 0.1)';
        });
        item.addEventListener('mouseout', () => {
            item.style.background = 'transparent';
        });
        item.addEventListener('click', onClick);
        return item;
    }

    createMenuSeparator() {
        const separator = document.createElement('div');
        separator.style.cssText = `
            height: 1px;
            background: rgba(255, 255, 255, 0.1);
            margin: 8px 0;
        `;
        return separator;
    }

    toggleShortcutsPopover() {
        if (!this.shortcutsPopover) return;
        const isOpen = this.shortcutsPopover.classList.contains('is-open');
        if (!isOpen) {
            this.showShortcutsPopover();
        } else {
            this.hideShortcutsPopover();
        }
    }

    showShortcutsPopover() {
        if (!this.shortcutsPopover) return;
        if (this._popoverHideTimeout) {
            clearTimeout(this._popoverHideTimeout);
            this._popoverHideTimeout = null;
        }
        this.shortcutsPopover.classList.add('is-open');
        // resizeWindowToContent disabled — window stays at fixed width
    }

    hideShortcutsPopover() {
        if (!this.shortcutsPopover) return;
        this.shortcutsPopover.classList.remove('is-open');
        // resizeWindowToContent disabled — window stays at fixed width
    }

    queueHideShortcutsPopover() {
        if (!this.shortcutsPopover) return;
        if (this._popoverHideTimeout) clearTimeout(this._popoverHideTimeout);
        this._popoverHideTimeout = setTimeout(() => this.hideShortcutsPopover(), 180);
    }
}

// Initialize when DOM is ready
let mainWindowUI;
if (typeof document !== 'undefined') {
    // Add immediate visual indicator that script is loading
    const style = document.createElement('style');
    document.head.appendChild(style);

    document.addEventListener('DOMContentLoaded', () => {

        mainWindowUI = new MainWindowUI();
        mainWindowUI.init();
        // Make it globally accessible for debugging
        window.mainWindowUI = mainWindowUI;
    });
}

// module.exports = MainWindowUI; // Not needed in browser context

// ── Functional API ──
// Create and initialize the toolbar using a factory function
export function createMainWindowUI() {
  const ui = new MainWindowUI();
  return {
    init: () => ui.init(),
    getCurrentSkill: () => ui.currentSkill,
    getIsRecording: () => ui.isRecording,
    getIsInteractive: () => ui.isInteractive,
  };
}
