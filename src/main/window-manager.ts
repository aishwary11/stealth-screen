// @ts-nocheck

const SCREEN_SAVER_LEVEL = 'screen-saver';
const POPUP_MENU_LEVEL = 'popup-menu';
const COLOR_TRANSPARENT = '#00000000';

import { BrowserWindow, desktopCapturer, screen, shell } from "electron";
import * as config from '../core/config';

function createWindowManager() {
  const delay = (ms) => new Promise(r => setTimeout(r, ms));
  let windows = new Map();
  let activeWindow = 'main';
  const isInteractive = true; // main toolbar always interactive;
  let isVisible = false;
  let currentDisplay = null;
  let screenWatcher = null;
  let desktopWatcher = null;
  let screenCaptureAvailabilityWatcher = null;
  let isScreenBeingShared = false;
  let wasVisibleBeforeSharing = false;
  let isCheckingScreenCaptureStatus = false;
  let isInitialized = false;
  let isInitializing = false;
      let lastActiveSpace = null;
  let screenCaptureStatus = { available: null, lastError: null, lastCheckedAt: null };
  let isRecording = false;
  let lastEnforceTime = 0;
  let enforceDebounceMs = 1000;
  let focusLocked = false;
  let _cursorCssNone = "*, *::before, *::after { cursor: none !important; }";
  let _cursorCssDefault = "*, *::before, *::after { cursor: default !important; }";
  let _warnedNoContentProtection = false;
let bindWindows = true;
  const windowGap = 10;

  const windowConfigs: Record<string, any> = {
    main: {
      width: 520,
      height: 35,
      useContentSize: true,
      file: 'index.html',
      title: 'Stealth Screen'
    },
    chat: {
      width: 500,
      height: 700,
      file: 'chat.html',
      title: 'Chat'
    },
    llmResponse: {
      width: 840,
      height: 480,
      file: 'llm-response.html',
      title: 'AI Response',
      alwaysOnTop: true
    },
    settings: {
      width: 400,
      height: 380,
      file: 'settings.html',
      title: 'Settings',
      frame: false,
      titleBarStyle: 'hidden',
      transparent: true,
      skipTaskbar: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      closable: false,
      alwaysOnTop: true,
      visibleOnAllWorkspaces: true,
      fullscreenable: false
    },
    onboarding: {
      width: 560,
      height: 680,
      file: 'onboarding.html',
      title: 'Welcome',
      frame: false,
      titleBarStyle: 'hidden',
      transparent: true,
      skipTaskbar: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      closable: true,
      alwaysOnTop: true,
      visibleOnAllWorkspaces: true,
      fullscreenable: false
    }
  };
  const boundWindowsPosition = { x: 0, y: 0 };

  function _isOverlayType(type) {
    return type === 'llmResponse' || type === 'chat';
  }

  function setupScreenCaptureAvailabilityWatcher() {
    // Avoid screencast portal errors on Linux/Wayland by disabling periodic detection
    if (process.platform === 'linux') {
      return;
    }

    if (screenCaptureAvailabilityWatcher) {
      clearInterval(screenCaptureAvailabilityWatcher);
    }

    // This is only a capture availability probe. desktopCapturer.getSources()
    // cannot tell whether another app is currently sharing the screen.
    screenCaptureAvailabilityWatcher = setInterval(async () => {
      await checkScreenCaptureAvailability();
    }, 5000); // Check every 5 seconds instead of 1

  }

  function setupWindowEventHandlers() {
    windows.forEach((window, type) => {
      window.on('closed', () => {
        windows.delete(type);
      });

      window.on('focus', () => {
        activeWindow = type;
      });

      // SIMPLIFIED blur handler - no aggressive re-focusing
      window.on('blur', () => {
        // Only log, don't force focus back
      });

      window.on('show', () => {
      });

      window.on('hide', () => {
      });

      // Handle window minimize attempts
      window.on('minimize', (event) => {
        event.preventDefault();
      });

      window.on('restore', () => {
        // Simplified restore handling
      });
    });
  }

  function showOnCurrentDesktop(win) {
    if (!win || win.isDestroyed()) return;

    const llmWin = windows.get('llmResponse');
    const isLLM = llmWin && !llmWin.isDestroyed() && win.id === llmWin.id;

    // Reinforce taskbar hiding — show() can reset skipTaskbar on some platforms
    win.setSkipTaskbar(true);

    if (process.platform === 'darwin') {
      // macOS: prevent space switching and keep visibility stable
      win.hide();
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

      const setMacOSAlwaysOnTop = () => {
        if (win.isDestroyed()) return;
        try {
          win.setAlwaysOnTop(true, SCREEN_SAVER_LEVEL, 2);
        } catch {
          try { win.setAlwaysOnTop(true, POPUP_MENU_LEVEL, 2); }
          catch {
            try { win.setAlwaysOnTop(true, 'floating', 2); }
            catch { win.setAlwaysOnTop(true); }
          }
        }
      };

      setMacOSAlwaysOnTop();

      setTimeout(async () => {
        if (win.isDestroyed()) return;
        win.show();
        win.focus();
        win.setSkipTaskbar(true);
        setMacOSAlwaysOnTop();
        await delay(100);
        if (!win.isDestroyed()) setMacOSAlwaysOnTop();
        await delay(200);
        if (win.isDestroyed()) return;
        if (!isLLM) win.setVisibleOnAllWorkspaces(false);
        setMacOSAlwaysOnTop();
      }, 50);
    } else {
      // Linux/Windows
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      win.setAlwaysOnTop(true);
      win.show();
      win.focus();
      // Reinforce taskbar hiding after show()
      win.setSkipTaskbar(true);
      setTimeout(() => {
        if (win.isDestroyed()) return;
        if (!isLLM) {
          win.setVisibleOnAllWorkspaces(false);
        }
        win.setAlwaysOnTop(true);
      }, 500);
    }

  }

  function positionBoundWindows() {
    const mainWindow = windows.get('main');
    const llmWindow = windows.get('llmResponse');

    if (!mainWindow || !llmWindow) return;

    const display = currentDisplay ?? screen.getPrimaryDisplay();
    const { x: displayX, y: displayY, width: screenWidth } = display.workArea;

    const [mainWidth, mainHeight] = mainWindow.getSize();
    const [llmWidth] = llmWindow.getSize();

    // Always position at the top of the screen with small margin
    const topMargin = 20;
    const startY = displayY + topMargin;

    // Use the wider window for horizontal centering
    const maxWidth = Math.max(mainWidth, llmWidth);

    // Center horizontally on the display
    const xPosition = displayX + Math.round((screenWidth - maxWidth) / 2);

    // Ensure windows don't go outside screen bounds horizontally
    const adjustedMainX = Math.max(displayX, Math.min(displayX + screenWidth - mainWidth, xPosition));
    const adjustedLlmX = Math.max(displayX, Math.min(displayX + screenWidth - llmWidth, xPosition));

    // Position main window (top)
    const mainX = adjustedMainX;
    const mainY = startY;
    mainWindow.setPosition(mainX, mainY);

    // Position LLM response window below with gap
    const llmX = adjustedLlmX;
    const llmY = startY + mainHeight + windowGap;
    llmWindow.setPosition(llmX, llmY);

    // Update stored position (use main window position as reference)
    boundWindowsPosition = { x: adjustedMainX, y: startY };

  }

  function moveBoundWindows(deltaX, deltaY) {
    if (!bindWindows) return;

    const mainWindow = windows.get('main');
    const llmWindow = windows.get('llmResponse');

    if (!mainWindow || !llmWindow) return;

    const display = currentDisplay ?? screen.getPrimaryDisplay();
    const { x: displayX, y: displayY, width: screenWidth, height: screenHeight } = display.workArea;

    // Get current positions and sizes
    const [mainX, mainY] = mainWindow.getPosition();
    const [llmX] = llmWindow.getPosition();
    const [mainWidth, mainHeight] = mainWindow.getSize();
    const [llmWidth, llmHeight] = llmWindow.getSize();

    // Calculate total height for bounds checking
    const totalHeight = mainHeight + windowGap + llmHeight;
    const topMargin = 20;
    const minY = displayY + topMargin;

    const newMainX = Math.max(displayX, Math.min(displayX + screenWidth - mainWidth, mainX + deltaX));
    const newMainY = Math.max(minY, Math.min(displayY + screenHeight - totalHeight, mainY + deltaY));

    const newLlmX = Math.max(displayX, Math.min(displayX + screenWidth - llmWidth, llmX + deltaX));
    const newLlmY = newMainY + mainHeight + windowGap;

    // Move both windows
    mainWindow.setPosition(newMainX, newMainY);
    llmWindow.setPosition(newLlmX, newLlmY);

    // Update stored position (use main window as reference)
    boundWindowsPosition.x = newMainX;
    boundWindowsPosition.y = newMainY;

  }

  function handleScreenSharingStarted() {

    windows.forEach((window, _type) => {
      if (!window.isDestroyed()) {
        window.hide();
        window.setPosition(-10000, -10000);
      }
    });
  }

  function hideAllWindows() {
    windows.forEach((window, type) => {
      if (type !== 'llmResponse') {
        window.hide();
      }
    });

    isVisible = false;
  }

  function setInteractive(interactive) {
    isInteractive = interactive;

    const cursorCss = interactive ? _cursorCssDefault : _cursorCssNone;

    windows.forEach((window, type) => {
      if (window.isDestroyed()) return;

      if (type === 'main') {
        window.setIgnoreMouseEvents(false);
        try {
          window.webContents.insertCSS(_cursorCssDefault);
        } catch { /* Error: */ }
      } else {
        window.setIgnoreMouseEvents(!interactive);
        try {
          window.webContents.insertCSS(cursorCss);
        } catch { /* Error: */ }
      }
      window.webContents.send('interaction-mode-changed', interactive);
    });
  }

  function forceAlwaysOnTopForAllWindows() {
    enforceAlwaysOnTopForAllWindows();
  }

  function showLLMResponse(content, metadata = {}) {

    function hideLLMResponse() {
      const llmWindow = windows.get('llmResponse');
      if (llmWindow) {
        llmWindow.hide();
      }
    }

    function hideSettings() {
      const settingsWindow = windows.get('settings');
      if (settingsWindow) {
        settingsWindow.hide();
      }
    }

    function hideOnboarding() {
      const onboardingWindow = windows.get('onboarding');
      if (onboardingWindow) {
        onboardingWindow.hide();
      }
    }

    function closeOnboarding() {
      const onboardingWindow = windows.get('onboarding');
      if (onboardingWindow && !onboardingWindow.isDestroyed()) {
        onboardingWindow.close();
      }
      windows.delete('onboarding');
    }

    function calculateOptimalWindowSize(contentMetrics) {
      const display = currentDisplay ?? screen.getPrimaryDisplay();
      const { width: screenWidth, height: screenHeight } = display.workArea || display.workAreaSize;

      // Fixed width - never shrink or grow based on content
      const width = Math.min(840, screenWidth * 0.85);
      let height = 480;

      if (contentMetrics && typeof contentMetrics === 'object') {
        const lineCount = Number(contentMetrics.lineCount) || 20;
        height = Math.min(Math.max(lineCount * 22 + 80, 300), screenHeight * 0.8);
      }

      return {
        width: Math.round(Number(width)) || 840,
        height: Math.round(Number(height)) || 480
      };
    }

    function centerWindow(window) {
      const display = currentDisplay ?? screen.getPrimaryDisplay();
      const { x: displayX, y: displayY, width: screenWidth } = display.workArea || display.workAreaSize;
      const [windowWidth] = window.getSize();

      // Center horizontally but position at top
      const topMargin = 20;
      const x = displayX + Math.round((screenWidth - windowWidth) / 2);
      const y = displayY + topMargin;

      window.setPosition(x, y);

    }

    function broadcastToAllWindows(channel, data) {
      windows.forEach((window: BrowserWindow) => {
        try {
          if (!window.isDestroyed() && window.webContents && !window.webContents.isDestroyed()) {
            window.webContents.send(channel, data);
          }
        } catch { /* Window frame disposed */ }
      });

    }

    function sendToWindow(type: string, channel: string, data: unknown) {
      const win = windows.get(type);
      try {
        if (win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) {
          win.webContents.send(channel, data);
        }
      } catch { /* Error sending message to window */ }
    }

    function getWindow(type) {
      return windows.get(type);
    }

    function getActiveWindow() {
      return windows.get(activeWindow);
    }

    function getWindowStats() {
      const stats = {};

      windows.forEach((window, type) => {
        stats[type] = {
          isVisible: window.isVisible(),
          isFocused: window.isFocused(),
          position: window.getPosition(),
          size: window.getSize()
        };
      });

      return {
        windows: stats,
        activeWindow: activeWindow,
        isInteractive: isInteractive,
        isVisible: isVisible,
        isScreenBeingShared: isScreenBeingShared,
        screenCaptureStatus: { ...screenCaptureStatus }
      };
    }

    function destroyAllWindows() {
      windows.forEach((window) => {
        if (!window.isDestroyed()) {
          window.destroy();
        }
      });

      windows.clear();

      // Clean up all watchers
      if (screenWatcher) {
        clearInterval(screenWatcher);
        screenWatcher = null;
      }

      if (desktopWatcher) {
        clearInterval(desktopWatcher);
        desktopWatcher = null;
      }

      if (screenCaptureAvailabilityWatcher) {
        clearInterval(screenCaptureAvailabilityWatcher);
        screenCaptureAvailabilityWatcher = null;
      }

    }

    function trackDesktopChanges() {
      if (isScreenBeingShared) return;

      // Simplified tracking - just log changes
      if (process.platform === 'darwin') {
        const cursorPoint = screen.getCursorScreenPoint();
        const currentSpaceSignature = `${cursorPoint.x}_${cursorPoint.y}`;
        lastActiveSpace = currentSpaceSignature;
      }
    }

    function isInScreenSharingMode() {
      return isScreenBeingShared;
    }

    function getWindowBindingStatus() {
      return {
        enabled: bindWindows,
        gap: windowGap,
        position: boundWindowsPosition
      };
    }

    function hideChatWindow() {
      const chatWindow = windows.get('chat');
      if (chatWindow && !chatWindow.isDestroyed()) {
        chatWindow.hide();
      }
    }

    function broadcastSkillChange(skill) {
      windows.forEach((window) => {
        if (!window.isDestroyed()) {
          window.webContents.send('skill-changed', { skill });
        }
      });
    }

    function applyStealthToOverlays() {
      windows.forEach((window, type) => {
        if (!window.isDestroyed() && _isOverlayType(type)) {
          window.setIgnoreMouseEvents(true);
          try {
            window.webContents.insertCSS(_cursorCssNone);
          } catch { /* Error: */ }
        }
      });
    }

    function showAllWindows() {
      if (isScreenBeingShared) {
        return;
      }

      windows.forEach((window, type) => {
        if (type !== 'llmResponse') { // Don't show LLM response unless it has content
          showOnCurrentDesktop(window);
        }
      });

      isVisible = true;
      let activeWindow = windows.get(activeWindow);
      if (activeWindow) {
        activeWindow.focus();
      }

    }

    function showChatWindow() {
      const chatWindow = windows.get('chat');
      if (chatWindow && !chatWindow.isDestroyed()) {
        showOnCurrentDesktop(chatWindow);
      }
    }

    function positionWindow(window, type) {
      const display = currentDisplay ?? screen.getPrimaryDisplay();
      const { x: displayX, y: displayY, width: screenWidth } = display.workArea || display.workAreaSize;

      if (bindWindows && (type === 'main' || type === 'llmResponse')) {
        // Position bound windows together
        positionBoundWindows();
        return;
      }

      // All windows positioned at top of screen with small margin
      const topMargin = 20;
      const [windowWidth] = window.getSize();

      const positions = {
        main: { x: displayX + 50, y: displayY + topMargin },
        chat: { x: displayX + screenWidth - windowWidth - 50, y: displayY + topMargin },
        llmResponse: { x: displayX + (screenWidth - windowWidth) / 2, y: displayY + topMargin },
        settings: { x: displayX + (screenWidth - windowWidth) / 2, y: displayY + topMargin }
      };

      const position = positions[type] || { x: displayX + 100, y: displayY + topMargin };
      window.setPosition(position.x, position.y);

    }

    function setWindowBinding(enabled) {
      bindWindows = enabled;

      if (enabled) {
        // Position bound windows when binding is enabled
        const mainWindow = windows.get('main');
        const llmWindow = windows.get('llmResponse');

        if (mainWindow && llmWindow) {
          positionBoundWindows();
        }
      }
      return bindWindows;
    }

    function setWindowGap(gap) {
      windowGap = Math.max(0, gap);

      // Re-position if currently bound
      if (bindWindows) {
        positionBoundWindows();
      }

      return windowGap;
    }

    function showLLMLoading() {
      if (isScreenBeingShared) {
        return;
      }

      const llmWindow = windows.get('llmResponse');
      if (llmWindow) {
        llmWindow.webContents.send('show-loading');
        showOnCurrentDesktop(llmWindow);

        // Position bound windows when LLM loading is shown
        if (bindWindows) {
          positionBoundWindows();
        }
      }
    }

    function moveWindowsToActiveScreen() {
      if (!currentDisplay || isScreenBeingShared) return;

      const { x: displayX, y: displayY, width: displayWidth } = currentDisplay.workArea;

      // Handle bound windows specially
      if (bindWindows) {
        const mainWindow = windows.get('main');
        const llmWindow = windows.get('llmResponse');

        if (mainWindow && llmWindow && !mainWindow.isDestroyed() && !llmWindow.isDestroyed()) {
          // Position bound windows on the new screen and ensure they appear on current desktop
          positionBoundWindows();
          if (mainWindow.isVisible()) showOnCurrentDesktop(mainWindow);
          if (llmWindow.isVisible()) showOnCurrentDesktop(llmWindow);
        }
      }

      windows.forEach((window, type) => {
        if (!window?.isDestroyed()) {
          // Skip main and llmResponse if they're bound (already handled above)
          if (bindWindows && (type === 'main' || type === 'llmResponse')) {
            return;
          }

          const [windowWidth] = window.getSize();

          let newX, newY;

          // All windows positioned at top of screen
          const topMargin = 20;

          switch (type) {
            case 'main':
              newX = displayX + 50;
              newY = displayY + topMargin;
              break;
            case 'chat':
              newX = displayX + displayWidth - windowWidth - 50;
              newY = displayY + topMargin;
              break;
            case 'skills':
              newX = displayX + 50;
              newY = displayY + topMargin + 100; // Slightly lower to avoid overlap
              break;
            case 'llmResponse':
            case 'settings':
              newX = displayX + (displayWidth - windowWidth) / 2;
              newY = displayY + topMargin;
              break;
            default:
              newX = displayX + 100;
              newY = displayY + topMargin;
          }

          window.setPosition(Math.round(newX), Math.round(newY));

          // Ensure always-on-top is maintained after moving
          if (process.platform === 'darwin') {
            window.setAlwaysOnTop(true, SCREEN_SAVER_LEVEL, 1);
          } else {
            window.setAlwaysOnTop(true);
          }

          // Ensure window appears on current desktop if it's visible
          if (window.isVisible()) {
            showOnCurrentDesktop(window);
          }

        }
      });
    }

    function startScreenSharingMode() {
      if (!isScreenBeingShared) {
        isScreenBeingShared = true;
        wasVisibleBeforeSharing = isVisible;
        handleScreenSharingStarted();
      }
    }

    function applyStealthMeasures(window: Electron.BrowserWindow) {
      // Enhanced always-on-top enforcement for all platforms
      if (process.platform === 'darwin') {
        // macOS: Use native window level constants for maximum effectiveness
        try {
          // Try the most aggressive levels first
          const levels = [
            SCREEN_SAVER_LEVEL,    // Highest level
            POPUP_MENU_LEVEL,     // Menu level
            'modal-panel',     // Modal panel level
            'floating',        // Floating level
            'normal'           // Fallback to normal with alwaysOnTop
          ];

          let levelSet = false;
          for (const level of levels) {
            try {
              window.setAlwaysOnTop(true, level, 1);
              levelSet = true;
              break;
            } catch { /* Error */ }
          }

          if (!levelSet) {
            window.setAlwaysOnTop(true);
          }

          setTimeout(async () => {
            if (!window.isDestroyed()) {
              try {
                window.setAlwaysOnTop(false);
                await delay(50);
                if (!window.isDestroyed()) {
                  window.setAlwaysOnTop(true, 'floating', 1);
                }
              } catch { /* Error */ }
            }
          }, 200);

        } catch {
          window.setAlwaysOnTop(true);
        }
      } else if (process.platform === 'win32') {
        window.setAlwaysOnTop(true);
        // Re-enforce after a delay to survive OS re-ordering
        setTimeout(() => {
          if (!window.isDestroyed()) window.setAlwaysOnTop(true);
        }, 500);

      } else {
        window.setAlwaysOnTop(true);
      }

      // Ensure window appears on all workspaces/desktops initially
      window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

      // Hide from taskbar to maintain stealth
      window.setSkipTaskbar(true);

      // Hide cursor over overlay when in stealth mode so the cursor looks
      // "relative" to whatever app is underneath. When toggled to interactive,
      // setInteractive() swaps this to cursor:default.
      const CURSOR_CSS_NONE = `*, *::before, *::after { cursor: none !important; }`;
      const CURSOR_CSS_DEFAULT = `*, *::before, *::after { cursor: default !important; }`;
      _cursorCssNone = CURSOR_CSS_NONE;
      _cursorCssDefault = CURSOR_CSS_DEFAULT;
      const initialCursorCss = isInteractive ? CURSOR_CSS_DEFAULT : CURSOR_CSS_NONE;
      window.webContents.insertCSS(initialCursorCss);
      window.webContents.on('dom-ready', () => {
        if (!window.isDestroyed()) {
          window.webContents.insertCSS(isInteractive ? _cursorCssDefault : _cursorCssNone);
        }
      });
      window.setContentProtection(true);
      if (process.platform === 'linux' && !_warnedNoContentProtection) {
        _warnedNoContentProtection = true;
      }

      // More aggressive event listeners to maintain always-on-top behavior
      const enforceAlwaysOnTop = () => {
        if (!window.isDestroyed()) {
          try {
            if (process.platform === 'darwin') {
              // Try multiple levels on macOS
              window.setAlwaysOnTop(true, 'floating', 1);
              setTimeout(() => {
                if (!window.isDestroyed()) {
                  window.setAlwaysOnTop(true, SCREEN_SAVER_LEVEL, 1);
                }
              }, 50);
            } else {
              window.setAlwaysOnTop(true);
            }
          } catch { /* Error setting always-on-top level */ }
        }
      };

      // Event-based enforcement
      window.on('blur', async () => {
        for (const ms of [50, 200, 500]) { await delay(ms); enforceAlwaysOnTop(); }
      });

      window.on('show', async () => {
        for (const ms of [50, 200]) { await delay(ms); enforceAlwaysOnTop(); }
      });

      window.on('focus', async () => {
        await delay(50); enforceAlwaysOnTop();
      });

      window.on('restore', async () => {
        await delay(50); enforceAlwaysOnTop();
      });

      // Periodic enforcement every 3 seconds (more frequent)
      const periodicEnforcement = setInterval(() => {
        if (window.isDestroyed()) {
          clearInterval(periodicEnforcement);
          return;
        }
        enforceAlwaysOnTop();
      }, 3000);

    }

    function toggleInteraction() {
      setInteractive(!isInteractive);

      // Ensure all windows remain always-on-top after interaction mode change
      enforceAlwaysOnTopForAllWindows();

      return isInteractive;
    }

    function showSettings() {
      if (isScreenBeingShared) return;

      const settingsWindow = windows.get('settings');
      if (settingsWindow) {
        showOnCurrentDesktop(settingsWindow);
        centerWindow(settingsWindow); // This now positions at top-center

        // Notify that settings window is shown
        setTimeout(() => {
          settingsWindow.webContents.send('settings-window-shown');
        }, 50);

      }
    }

    function expandLLMWindow(contentMetrics = null) {
      const llmWindow = windows.get('llmResponse');
      if (!llmWindow || isScreenBeingShared) return;

      const optimalSize = calculateOptimalWindowSize(contentMetrics);

      // Ensure we have valid numbers for setSize
      const width = Math.round(Number(optimalSize.width)) || 840;
      const height = Math.round(Number(optimalSize.height)) || 480;

      llmWindow.setSize(width, height);

      // If windows are bound, position them together; otherwise center the LLM window
      if (bindWindows) {
        positionBoundWindows();
      } else {
        centerWindow(llmWindow);
      }

    }

    function handleRecordingStopped() {
      isRecording = false;
      // Notify all windows about recording state
      broadcastToAllWindows('recording-stopped');
    }

    function setupDesktopTracking() {
      // MUCH less aggressive desktop tracking
      desktopWatcher = setInterval(() => {
        trackDesktopChanges();
      }, 10000); // Changed from 1500ms to 10000ms (10 seconds)

    }

    function switchToWindow(windowType) {
      if (windows.has('chat') && windows.get('chat').isVisible()) {
        hideChatWindow();
        return;
      }

      if (!windowConfigs[windowType]) {
        return;
      }

      if (isScreenBeingShared) {
        return;
      }

      const targetWindow = windows.get(windowType);
      if (targetWindow) {
        showOnCurrentDesktop(targetWindow);

        activeWindow = windowType;

      }
    }

    function toggleVisibility() {
      if (isScreenBeingShared) {
        return isVisible;
      }

      if (isVisible) {
        hideAllWindows();
      } else {
        showAllWindows();
      }

      return isVisible;
    }

    function handleRecordingStarted() {
      isRecording = true;
      showChatWindow();
      // Notify all windows about recording state
      broadcastToAllWindows('recording-started');
    }

    function toggleWindowBinding() {
      return setWindowBinding(!bindWindows);
    }

    function handleScreenSharingStopped() {

      if (wasVisibleBeforeSharing) {
        moveWindowsToActiveScreen();
        showAllWindows();
      }
    }

    function handleDisplayChange() {
      setTimeout(() => {
        moveWindowsToActiveScreen();
      }, 500);
    }

    function trackActiveScreen() {
      if (isScreenBeingShared) return;

      const cursorPoint = screen.getCursorScreenPoint();
      const activeDisplay = screen.getDisplayNearestPoint(cursorPoint);

      if (activeDisplay.id !== currentDisplay?.id) {
        currentDisplay = activeDisplay;
        moveWindowsToActiveScreen();

      }
    }

    function enableScreenSharingMode() {
      startScreenSharingMode();
    }

    function stopScreenSharingMode() {
      if (isScreenBeingShared) {
        isScreenBeingShared = false;
        handleScreenSharingStopped();
      }
    }

    function setupScreenTracking() {
      // Initialize with current cursor position to get the active display
      const cursorPoint = screen.getCursorScreenPoint();
      currentDisplay = screen.getDisplayNearestPoint(cursorPoint);

      screen.on('display-added', () => {
        handleDisplayChange();
      });

      screen.on('display-removed', () => {
        handleDisplayChange();
      });

      screen.on('display-metrics-changed', () => {
        handleDisplayChange();
      });

      // More frequent tracking during initialization
      screenWatcher = setInterval(() => {
        trackActiveScreen();
      }, 2000);

      // SIMPLIFIED desktop tracking
      setupDesktopTracking();

    }

    function disableScreenSharingMode() {
      stopScreenSharingMode();
    }





    async function initializeWindows(options = {}) {
      const { showMainWindow = true } = options;
      if (isInitialized || isInitializing) {
        return;
      }

      isInitializing = true;

      try {
        await createMainWindow({ autoShow: showMainWindow });
        await createChatWindow();
        await createLLMResponseWindow();
        await createSettingsWindow();

        setupWindowEventHandlers();
        setupScreenTracking();

        setupScreenCaptureAvailabilityWatcher();

        // Keep main toolbar interactive (buttons, drag).
        // Apply stealth (cursor:none + click-through) only to overlay windows.
        applyStealthToOverlays();

        // Optionally show the main window (deferred during onboarding)
        if (showMainWindow) {
          await showMainWindow();
        }

        isInitialized = true;
        isInitializing = false;
      } catch (error) {
        isInitializing = false;
        throw error;
      }
    }

    async function showMainWindow() {
      const mainWindow = windows.get('main');
      if (!mainWindow) return;

      // Immediate always-on-top enforcement for main window
      if (process.platform === 'darwin') {
        try {
          mainWindow.setAlwaysOnTop(true, SCREEN_SAVER_LEVEL, 2);
        } catch {
          mainWindow.setAlwaysOnTop(true, 'floating', 2);
        }

      } else {
        mainWindow.setAlwaysOnTop(true);
      }

      // Wait for app to fully initialize and detect current desktop
      await delay(100);
      showOnCurrentDesktop(mainWindow);

      // Additional enforcement after showing
      await delay(200);
      if (!mainWindow.isDestroyed()) {
        if (process.platform === 'darwin') {
          try {
            mainWindow.setAlwaysOnTop(true, SCREEN_SAVER_LEVEL, 2);
          } catch {
            mainWindow.setAlwaysOnTop(true, 'floating', 2);
          }
        } else {
          mainWindow.setAlwaysOnTop(true);
        }
      }

      isVisible = true;
      // Notify renderer to refresh speech availability
      mainWindow.webContents.send('main-window-shown', {});
    }

    async function createMainWindow(options = {}) {
      const { autoShow = true } = options;
      if (windows.has('main')) {
        return windows.get('main');
      }
      const window = await createWindow('main', false); // Don't show during creation
      windows.set('main', window);

      // Always-on-top must be set even when we're deferring the visual
      // show — it persists into the future showOnCurrentDesktop call.
      if (process.platform === 'darwin') {
        try {
          window.setAlwaysOnTop(true, SCREEN_SAVER_LEVEL, 2);
        } catch {
          window.setAlwaysOnTop(true, 'floating', 2);
        }
      } else {
        window.setAlwaysOnTop(true);
      }

      // Only auto-show when explicitly allowed (e.g. not during first-run
      // onboarding). The single entry point for showing the overlay is
      // `showMainWindow()` — callers control timing via the flag below.
      if (autoShow) {
        // Wait for app to fully initialize and detect current desktop
        setTimeout(async () => {
          showOnCurrentDesktop(window);
          await delay(200);
          if (!window.isDestroyed()) {
            if (process.platform === 'darwin') {
              try {
                window.setAlwaysOnTop(true, SCREEN_SAVER_LEVEL, 2);
              } catch {
                window.setAlwaysOnTop(true, 'floating', 2);
              }
            } else {
              window.setAlwaysOnTop(true);
            }
          }
        }, 100);
      }

      return window;
    }

    async function createChatWindow() {
      if (windows.has('chat')) {
        return windows.get('chat');
      }
      const window = await createWindow('chat');
      windows.set('chat', window);
      window.hide();
      return window;
    }

    async function createLLMResponseWindow() {
      if (windows.has('llmResponse')) {
        return windows.get('llmResponse');
      }
      const window = await createWindow('llmResponse');
      windows.set('llmResponse', window);

      window.hide();
      return window;
    }

    async function createSettingsWindow() {
      if (windows.has('settings')) {
        return windows.get('settings');
      }
      const window = await createWindow('settings');
      windows.set('settings', window);
      window.hide();
      return window;
    }

    async function createWindow(type, showOnCreate = false) {
      const windowConfig = windowConfigs[type];
      if (!windowConfig) {
        throw new Error(`Unknown window type: ${type}`);
      }
      const baseOptions = {
        width: windowConfig.width,
        height: windowConfig.height,
        webPreferences: {
          ...config.get('window.webPreferences'),
          nodeIntegration: false,
          contextIsolation: true,
          backgroundThrottling: false,
          devTools: true, // Enable DevTools for debugging
        },
        show: false, // Never show during creation, use showOnCurrentDesktop instead
        title: windowConfig.title,
        skipTaskbar: true,
        alwaysOnTop: true,
        contentProtection: true,
        visibleOnAllWorkspaces: true,
        fullscreenable: false,
        // Platform-specific always-on-top settings
        ...(process.platform === 'darwin' && {
          level: 'floating' // Start with floating level for macOS
        })
      };

      // Type-specific window configurations
      let browserWindowOptions;

      if (type === 'settings') {
        // Completely minimal settings window - no decorations at all
        browserWindowOptions = {
          ...baseOptions,
          frame: false,
          titleBarStyle: 'hidden',
          transparent: true,
          resizable: false,
          minimizable: false,
          maximizable: false,
          closable: false,
          hasShadow: false,
          backgroundColor: COLOR_TRANSPARENT,
          level: process.platform === 'darwin' ? 'floating' : undefined,
          // Additional macOS flags for better always-on-top behavior
          ...(process.platform === 'darwin' && {
            type: 'panel',
            acceptFirstMouse: true,
            disableAutoHideCursor: true
          })
        };
      } else if (type === 'onboarding') {
        // First-run onboarding wizard — same frameless/panel style as
        // settings, but closable (X button) and slightly larger.
        browserWindowOptions = {
          ...baseOptions,
          frame: false,
          titleBarStyle: 'hidden',
          transparent: true,
          resizable: false,
          minimizable: false,
          maximizable: false,
          closable: true,
          hasShadow: true,
          backgroundColor: COLOR_TRANSPARENT,
          level: process.platform === 'darwin' ? 'floating' : undefined,
          ...(process.platform === 'darwin' && {
            type: 'panel',
            acceptFirstMouse: true,
            disableAutoHideCursor: true
          })
        };
      } else if (type === 'main') {
        // Main window configuration - fit to content, completely frameless
        browserWindowOptions = {
          ...baseOptions,
          frame: false,
          titleBarStyle: 'hidden',
          titleBarOverlay: false,
          transparent: true,
          backgroundColor: COLOR_TRANSPARENT,
          // Allow resizing so users can adjust width; we will lock height in handlers
          resizable: true,
          // Keep the original max width as cap; allow small min width so it can collapse to one icon
          minWidth: 60,
          maxWidth: windowConfigs.main.width,
          minimizable: false,
          maximizable: false,
          closable: false,
          hasShadow: false,
          useContentSize: windowConfig.useContentSize || false,
          thickFrame: false,
          focusable: true,
          ...(process.platform === 'darwin' && {
            titleBarStyle: 'hiddenInset',
            trafficLightPosition: { x: -100, y: -100 },
            acceptFirstMouse: true,
            disableAutoHideCursor: true
          }),
          level: process.platform === 'darwin' ? 'floating' : undefined,
        };
      } else if (type === 'llmResponse') {
        // LLM Response window - completely frameless, just content
        browserWindowOptions = {
          ...baseOptions,
          frame: false,
          titleBarStyle: 'hidden',
          transparent: true,
          backgroundColor: COLOR_TRANSPARENT,
          resizable: true,
          minimizable: false,
          maximizable: false,
          closable: false,
          hasShadow: false,
          thickFrame: false,
          ...(process.platform === 'darwin' && {
            titleBarStyle: 'hiddenInset',
            trafficLightPosition: { x: -100, y: -100 },
            acceptFirstMouse: true
          }),
          level: process.platform === 'darwin' ? 'floating' : undefined,
        };
      } else if (type === 'chat') {
        // Chat window - frameless without window controls
        browserWindowOptions = {
          ...baseOptions,
          minWidth: config.get('window.minWidth'),
          minHeight: config.get('window.minHeight'),
          maxWidth: config.get('window.maxWidth'),
          maxHeight: config.get('window.maxHeight'),
          frame: false,
          titleBarStyle: 'hidden',
          transparent: true,
          resizable: true,
          minimizable: false,
          maximizable: false,
          closable: false,
          hasShadow: true,
          ...(process.platform === 'darwin' && {
            titleBarStyle: 'hiddenInset',
            trafficLightPosition: { x: -100, y: -100 },
            acceptFirstMouse: true
          }),
          level: process.platform === 'darwin' ? 'floating' : undefined,
        };
      } else {
        // Other windows (skills)
        browserWindowOptions = {
          ...baseOptions,
          minWidth: config.get('window.minWidth'),
          minHeight: config.get('window.minHeight'),
          maxWidth: config.get('window.maxWidth'),
          maxHeight: config.get('window.maxHeight'),
          frame: true,
          titleBarStyle: 'default',
          transparent: false,
          resizable: true,
          minimizable: false,
          maximizable: true,
          closable: true,
          hasShadow: true,
          level: process.platform === 'darwin' ? 'floating' : undefined,
        };
      }

      // Windows-specific settings
      if (process.platform === 'win32') {
        browserWindowOptions = {
          ...browserWindowOptions,
          parent: null,
          modal: false,
          thickFrame: false,
        };
      }

      browserWindowOptions.kiosk = false;
      browserWindowOptions.simpleFullscreen = false;

      const window = new BrowserWindow(browserWindowOptions);

      // Mute all audio output from every window
      window.webContents.setAudioMuted(true);

      // External links (GitHub, the website, Google AI Studio, etc.) must open in
      // the user's real browser, never inside the frameless overlay windows.
      // Deny any in-app window.open and hand http(s) URLs to the OS browser, and
      // block the current window from navigating away to an external site.
      window.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https?:\/\//i.test(url)) {
          shell.openExternal(url);
        }
        return { action: 'deny' };
      });
      window.webContents.on('will-navigate', (event, url) => {
        if (/^https?:\/\//i.test(url) && url !== window.webContents.getURL()) {
          event.preventDefault();
          shell.openExternal(url);
        }
      });

      // Load the HTML file
      await window.loadFile(windowConfig.file);

      // Position the window
      positionWindow(window, type);

      // Apply simplified stealth measures
      applyStealthMeasures(window, type);
      if (type === 'main') {
        window.setIgnoreMouseEvents(false);
      } else if (_isOverlayType(type)) {
        window.setIgnoreMouseEvents(true);
        window.webContents.insertCSS(_cursorCssNone);
      } else {
        window.setIgnoreMouseEvents(false);
      }

      // Horizontal-only resize behavior for main overlay window
      if (type === 'main') {
        try {
          if (typeof window.setMinimumSize === 'function') {
            // Set a conservative minimum width; height will be adjusted via IPC as needed
            window.setMinimumSize(60, windowConfig.height);
          }

          // Intercept user-initiated resizes to lock height and allow width changes only
          window.on('will-resize', (event, newBounds) => {
            try {
              // Keep current content height; only apply the new width
              const [, currentContentHeight] = window.getContentSize();
              event.preventDefault();
              // Enforce width within min/max bounds
              const minW = 60;
              const maxW = windowConfigs.main.width;
              const desiredW = Math.max(minW, Math.min(maxW, Math.round(newBounds.width || minW)));
              window.setContentSize(desiredW, Math.max(1, currentContentHeight));
            } catch {
              // Fallback: lock window height using window size
              try {

                const [, currentWindowHeight] = window.getSize();
                event.preventDefault();
                const minW = 60;
                const maxW = windowConfigs.main.width;
                const desiredW = Math.max(minW, Math.min(maxW, Math.round(newBounds.width || minW)));
                window.setSize(desiredW, Math.max(1, currentWindowHeight));
              } catch { /* noop */ }
            }
          });

          // When resized (by user or programmatically), keep bound windows aligned at top
          window.on('resize', () => {
            if (bindWindows) {
              positionBoundWindows();
            }
          });
        } catch { /* ignore */ }
      }

      // Show window on current desktop if requested
      if (showOnCreate) {
        showOnCurrentDesktop(window);
      }


      return window;
    }






























































    async function checkScreenCaptureAvailability() {
      if (isCheckingScreenCaptureStatus) {
        return;
      }

      isCheckingScreenCaptureStatus = true;
      const checkedAt = new Date().toISOString();

      try {
        await desktopCapturer.getSources({
          types: ['screen', 'window'],
          thumbnailSize: { width: 1, height: 1 }
        });

        screenCaptureStatus = {
          available: true,
          lastError: null,
          lastCheckedAt: checkedAt
        };
      } catch (error) {
        screenCaptureStatus = {
          available: false,
          lastError: error.message,
          lastCheckedAt: checkedAt
        };
      } finally {
        isCheckingScreenCaptureStatus = false;
      }
    }













    async function enforceAlwaysOnTopForAllWindows() {
      for (const window of windows.values()) {
        if (!window.isDestroyed()) {
          try {
            if (process.platform === 'darwin') {
              // Try multiple levels for macOS
              window.setAlwaysOnTop(true, POPUP_MENU_LEVEL, 1);

              await delay(100);
              if (!window.isDestroyed()) window.setAlwaysOnTop(true, 'floating', 1);
              await delay(100);
              if (!window.isDestroyed()) window.setAlwaysOnTop(true, SCREEN_SAVER_LEVEL, 1);
            } else {
              // Windows and Linux
              window.setAlwaysOnTop(true);

              await delay(100);
              if (!window.isDestroyed()) window.setAlwaysOnTop(true);
            }
          } catch {
            try {
              window.setAlwaysOnTop(true);
            } catch { /* Error setting always-on-top */ }
          }
        }
      }

    }


    async function testAlwaysOnTopForAllWindows() {
      const results = {};

      for (const [type, window] of windows) {
        if (!window.isDestroyed()) {
          try {
            const isAlwaysOnTop = window.isAlwaysOnTop();

            if (process.platform === 'darwin') {
              window.setAlwaysOnTop(true, SCREEN_SAVER_LEVEL, 2);
              await delay(50);
              if (!window.isDestroyed()) window.setAlwaysOnTop(true, POPUP_MENU_LEVEL, 2);
              await delay(50);
              if (!window.isDestroyed()) window.setAlwaysOnTop(true, 'floating', 2);
            } else {
              window.setAlwaysOnTop(true);
              await delay(50);
              if (!window.isDestroyed()) window.setAlwaysOnTop(true);
            }

            results[type] = {
              success: true,
              isAlwaysOnTop: isAlwaysOnTop,
              isVisible: window.isVisible(),
              isDestroyed: window.isDestroyed()
            };
          } catch (error) {
            results[type] = {
              success: false,
              error: error.message,
              isDestroyed: window.isDestroyed()
            };
          }
        } else {
          results[type] = {
            success: false,
            error: 'Window is destroyed'
          };
        }
      }


      return results;
    }


    if (isScreenBeingShared) {
      return;
    }

    const llmWindow = windows.get('llmResponse');
    if (!llmWindow) {
      return;
    }

    // Ensure window is not destroyed before use
    if (llmWindow.isDestroyed()) {
      return;
    }

    llmWindow.webContents.send('display-llm-response', {
      content,
      metadata,
      timestamp: new Date().toISOString()
    });

    showOnCurrentDesktop(llmWindow);

    // Position bound windows when LLM response is shown
    if (bindWindows) {
      positionBoundWindows();
    }

  }





  async function showOnboarding() {
    if (isScreenBeingShared) return null;

    let onboardingWindow = windows.get('onboarding');
    if (!onboardingWindow) {
      onboardingWindow = await createWindow('onboarding');
      windows.set('onboarding', onboardingWindow);

      // Once the wizard renderer signals it's ready, send it the
      // current first-run status so it can pre-populate correctly.
      onboardingWindow.webContents.once('did-finish-load', () => {
      });
    }

    showOnCurrentDesktop(onboardingWindow);
    centerWindow(onboardingWindow);
    onboardingWindow.focus();
    return onboardingWindow;
  }






























  return { init, initializeWindows, showMainWindow, createMainWindow, createChatWindow, createLLMResponseWindow, createSettingsWindow, createWindow, applyStealthMeasures, positionWindow, positionBoundWindows, moveBoundWindows, showOnCurrentDesktop, setupWindowEventHandlers, setupScreenCaptureAvailabilityWatcher, checkScreenCaptureAvailability, startScreenSharingMode, stopScreenSharingMode, handleScreenSharingStarted, handleScreenSharingStopped, switchToWindow, showAllWindows, hideAllWindows, toggleVisibility, _isOverlayType, applyStealthToOverlays, setInteractive, toggleInteraction, enforceAlwaysOnTopForAllWindows, forceAlwaysOnTopForAllWindows, testAlwaysOnTopForAllWindows, showLLMResponse, showLLMLoading, hideLLMResponse, showSettings, hideSettings, showOnboarding, hideOnboarding, closeOnboarding, expandLLMWindow, calculateOptimalWindowSize, centerWindow, broadcastToAllWindows, sendToWindow, getWindow, getActiveWindow, getWindowStats, destroyAllWindows, setupScreenTracking, handleDisplayChange, trackActiveScreen, moveWindowsToActiveScreen, setupDesktopTracking, trackDesktopChanges, enableScreenSharingMode, disableScreenSharingMode, isInScreenSharingMode, setWindowBinding, toggleWindowBinding, getWindowBindingStatus, setWindowGap, showChatWindow, hideChatWindow, handleRecordingStarted, handleRecordingStopped, broadcastSkillChange };
}

export default createWindowManager;
