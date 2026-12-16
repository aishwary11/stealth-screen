/**
 * Shared utilities for the Stealth-Screen app.
 * Reusable helpers, constants, and common patterns.
 */

// ── Window Level Constants ──────────────────────────────────────────────────
export const SCREEN_SAVER_LEVEL = "screen-saver";
export const POPUP_MENU_LEVEL = "pop-up-menu";
export const COLOR_TRANSPARENT = "#00000000";

// ── Async Delay ─────────────────────────────────────────────────────────────
/** Returns a promise that resolves after `ms` milliseconds. */
export const delay = (ms: number): Promise<void> =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

// ── Always-on-Top Helpers ───────────────────────────────────────────────────
/** Safely set always-on-top with fallback through decreasing priority levels. */
export function setAlwaysOnTopSafe(
  win: Electron.BrowserWindow,
  level: string = SCREEN_SAVER_LEVEL,
  relativeLevel: number = 2,
): void {
  if (win.isDestroyed()) return;
  try {
    win.setAlwaysOnTop(true, level as any, relativeLevel);
  } catch {
    try {
      win.setAlwaysOnTop(true, POPUP_MENU_LEVEL as any, relativeLevel);
    } catch {
      try {
        win.setAlwaysOnTop(true, "floating", relativeLevel);
      } catch {
        win.setAlwaysOnTop(true);
      }
    }
  }
}

/**
 * Put a window back at the top of the topmost band.
 *
 * Windows has one topmost tier (`HWND_TOPMOST`): the most recent
 * `SetWindowPos` wins. When another app takes the foreground — a browser or
 * meeting in fullscreen, or a topmost overlay window — it lands above ours.
 * Re-issuing `setAlwaysOnTop(true)` on a window that is already topmost is
 * cached away by Chromium and never reaches `SetWindowPos`, so the overlay
 * stays buried. Flipping the flag off and on in the same tick forces a real
 * z-order change; the compositor never presents the intermediate state.
 */
export function raiseAlwaysOnTop(win: Electron.BrowserWindow): void {
  if (!win || win.isDestroyed()) return;
  try {
    if (process.platform === "win32") {
      if (win.isAlwaysOnTop()) win.setAlwaysOnTop(false);
      win.setAlwaysOnTop(true, SCREEN_SAVER_LEVEL as any);
      return;
    }
    win.setAlwaysOnTop(true, SCREEN_SAVER_LEVEL as any);
  } catch {
    try {
      win.setAlwaysOnTop(true);
    } catch {
      /* window is being torn down */
    }
  }
}

/**
 * Enforce always-on-top with platform-specific retry pattern.
 * On macOS, tries multiple levels with delays between attempts.
 */
export async function enforceAlwaysOnTop(
  win: Electron.BrowserWindow,
  useDelay: (ms: number) => Promise<void> = delay,
): Promise<void> {
  if (win.isDestroyed()) return;

  if (process.platform === "darwin") {
    setAlwaysOnTopSafe(win, POPUP_MENU_LEVEL, 1);
    await useDelay(100);
    if (!win.isDestroyed()) setAlwaysOnTopSafe(win, "floating", 1);
    await useDelay(100);
    if (!win.isDestroyed()) setAlwaysOnTopSafe(win, SCREEN_SAVER_LEVEL, 1);
  } else {
    raiseAlwaysOnTop(win);
  }
}
