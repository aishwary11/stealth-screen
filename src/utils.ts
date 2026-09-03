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
    win.setAlwaysOnTop(true);
    await useDelay(100);
    if (!win.isDestroyed()) win.setAlwaysOnTop(true);
  }
}

/**
 * Check if a BrowserWindow exists and is not destroyed.
 * Useful as a guard before any window operation.
 */
export function isWindowValid(win: Electron.BrowserWindow | undefined | null): win is Electron.BrowserWindow {
  return win != null && !win.isDestroyed();
}
