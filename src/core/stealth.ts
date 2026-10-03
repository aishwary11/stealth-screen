"use strict";

/**
 * The capturing half of capture-stealth verification.
 *
 * `stealth-verify.ts` is the pure verdict engine (buffers in, verdict out);
 * this module is the I/O half: it photographs the screen twice — overlay
 * shown, overlay hidden — crops both frames to each protected window's rect,
 * and hands the pairs to `verifyFrames()`.
 *
 * Honesty rules inherited from stealth-verify:
 *   - A measurement that cannot be taken reports `unknown`, never `protected`.
 *   - The weakest per-window verdict wins.
 *   - Prior window visibility is restored no matter how the check ends.
 */

import { BrowserWindow, desktopCapturer, screen } from "electron";
import { verifyFrames, VERDICT, type CaptureVerdictType } from "./stealth-verify";

/** Window types whose invisibility must be proven. */
const CHECKED_WINDOW_TYPES = ["main", "llmResponse"] as const;

/** ms for the compositor to produce a frame after show/hide. */
const COMPOSITOR_SETTLE_MS = 350;

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface StealthCheckStats {
  windowType: string;
  differingRatio: number;
  shownNearBlackRatio: number;
  hiddenNearBlackRatio: number;
  comparedPixels: number;
}

export interface StealthCheckResult {
  verdict: CaptureVerdictType;
  reason: string | null;
  /** Weakest-verdict window, when a measurement was taken. */
  worstWindow: string | null;
  windows: StealthCheckStats[];
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Crop a BGRA bitmap to the intersection of `rect` and the image bounds. */
function cropBitmap(
  bitmap: Buffer,
  imageWidth: number,
  imageHeight: number,
  rect: Rect,
): { crop: Buffer; cropWidth: number; cropHeight: number } | null {
  const bytesPerPixel = 4;
  const x0 = Math.max(0, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(imageWidth, Math.ceil(rect.x + rect.width));
  const y1 = Math.min(imageHeight, Math.ceil(rect.y + rect.height));

  const cropWidth = x1 - x0;
  const cropHeight = y1 - y0;
  if (cropWidth <= 0 || cropHeight <= 0) {
    return null;
  }

  const crop = Buffer.alloc(cropWidth * cropHeight * bytesPerPixel);
  for (let row = 0; row < cropHeight; row += 1) {
    const srcStart = ((y0 + row) * imageWidth + x0) * bytesPerPixel;
    bitmap.copy(
      crop,
      row * cropWidth * bytesPerPixel,
      srcStart,
      srcStart + cropWidth * bytesPerPixel,
    );
  }
  return { crop, cropWidth, cropHeight };
}

/**
 * Grab one full-resolution frame of the display the given point sits on.
 * Returns null when capture is refused — callers must treat that as UNKNOWN.
 */
async function captureDisplay(point: {
  x: number;
  y: number;
}): Promise<{ bitmap: Buffer; width: number; height: number; displayId: number } | null> {
  const display = screen.getDisplayNearestPoint(point);
  const sources = await desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: {
      // Physical pixels, not DIPs — matches what the OS compositor sends.
      width: Math.ceil(display.size.width * display.scaleFactor),
      height: Math.ceil(display.size.height * display.scaleFactor),
    },
  });

  const source = sources.find((s) => s.display_id === String(display.id)) || sources[0];
  const image = source?.thumbnail;
  if (!image || image.isEmpty()) {
    return null;
  }

  return {
    bitmap: image.toBitmap(),
    width: image.getSize().width,
    height: image.getSize().height,
    displayId: display.id,
  };
}

/** Union of window bounds; also records prior visibility for restore. */
function collectWindowLayout(windows: Array<{ type: string; win: Electron.BrowserWindow }>) {
  let bounds: Rect | null = null;
  const priorVisibility = new Map<string, boolean>();
  for (const { type, win } of windows) {
    priorVisibility.set(type, win.isVisible());
    const b = win.getBounds();
    if (!bounds) {
      bounds = { ...b };
    } else {
      const x = Math.min(bounds.x, b.x);
      const y = Math.min(bounds.y, b.y);
      bounds = {
        x,
        y,
        width: Math.max(bounds.x + bounds.width, b.x + b.width) - x,
        height: Math.max(bounds.y + bounds.height, b.y + b.height) - y,
      };
    }
  }
  return { union: bounds as Rect, priorVisibility };
}

/**
 * Photograph the display once with the overlays shown and once with them
 * hidden, restoring prior visibility either way. Returns null frames when
 * capture failed — the caller must report UNKNOWN, never PROTECTED.
 */
async function captureShownHiddenPair(
  windows: Array<{ win: Electron.BrowserWindow }>,
  priorVisibility: Map<string, boolean>,
  types: string[],
  anchor: { x: number; y: number },
) {
  let shown: Awaited<ReturnType<typeof captureDisplay>> = null;
  let hidden: Awaited<ReturnType<typeof captureDisplay>> = null;
  let captureError: string | null = null;

  try {
    for (const { win } of windows) {
      if (!win.isVisible()) win.showInactive();
    }
    await delay(COMPOSITOR_SETTLE_MS);
    shown = await captureDisplay(anchor);

    for (const { win } of windows) {
      win.hide();
    }
    await delay(COMPOSITOR_SETTLE_MS);
    hidden = await captureDisplay(anchor);
  } catch (error) {
    captureError = (error as Error).message || String(error);
  } finally {
    // Restore what the user had before, whatever happened above.
    for (let i = 0; i < windows.length; i += 1) {
      try {
        if (priorVisibility.get(types[i])) {
          windows[i].win.showInactive();
        }
      } catch {
        /* window died mid-check; nothing to restore */
      }
    }
  }

  return { shown, hidden, captureError };
}

/** Severity rank — higher means more broken. */
const VERDICT_RANK: Record<string, number> = {
  [VERDICT.PROTECTED]: 0,
  [VERDICT.UNCERTAIN]: 1,
  [VERDICT.DEGRADED]: 2,
  [VERDICT.UNKNOWN]: 2.5,
  [VERDICT.UNPROTECTED]: 3,
};

/** Compare one window's shown/hidden crops and fold the verdict into the running worst. */
function compareWindow(
  type: string,
  win: Electron.BrowserWindow,
  shown: { bitmap: Buffer; width: number; height: number },
  hidden: { bitmap: Buffer; height: number },
  scaleX: number,
  scaleY: number,
  state: {
    results: StealthCheckStats[];
    worst: CaptureVerdictType;
    reason: string | null;
    worstWindow: string | null;
  },
): void {
  if (win.isDestroyed()) return;
  const rect = win.getBounds();
  const pixelRect: Rect = {
    x: rect.x * scaleX,
    y: rect.y * scaleY,
    width: rect.width * scaleX,
    height: rect.height * scaleY,
  };

  const shownCrop = cropBitmap(shown.bitmap, shown.width, shown.height, pixelRect);
  const hiddenCrop = cropBitmap(hidden.bitmap, shown.width, shown.height, pixelRect);
  if (!shownCrop || !hiddenCrop) {
    state.results.push({
      windowType: type,
      differingRatio: 0,
      shownNearBlackRatio: 0,
      hiddenNearBlackRatio: 0,
      comparedPixels: 0,
    });
    if (state.worst !== VERDICT.UNPROTECTED) {
      state.worst = VERDICT.UNCERTAIN;
      state.reason = `The ${type} window's rect fell outside the captured frame.`;
      state.worstWindow = type;
    }
    return;
  }

  const { verdict, reason, stats } = verifyFrames(shownCrop.crop, hiddenCrop.crop);
  state.results.push({
    windowType: type,
    differingRatio: stats.differingRatio,
    shownNearBlackRatio: stats.shownNearBlackRatio,
    hiddenNearBlackRatio: stats.hiddenNearBlackRatio,
    comparedPixels: stats.comparedPixels,
  });

  if (VERDICT_RANK[verdict] > VERDICT_RANK[state.worst]) {
    state.worst = verdict as CaptureVerdictType;
    state.reason = reason;
    state.worstWindow = type;
  }
}

/**
 * Bright surface shown beneath the checked windows for a rescue pass.
 *
 * The check compares captures taken with the overlays shown vs hidden. When
 * whatever sits behind the overlays is near-black, both frames match AND are
 * dark, so the engine cannot tell "overlay present" from "dark desktop" and
 * honestly reports UNCERTAIN. Re-measuring over a bright underlay makes both
 * outcomes decisive: if protection works, shown and hidden frames are
 * identical (both expose the white surface); if it is broken, the overlay
 * stands out against white. The check therefore never depends on ambient
 * desktop content. The surface flashes for the duration of one pass (~1s)
 * when triggered; it is focusless and destroyed immediately after.
 */
function createStealthUnderlay(union: Rect): Electron.BrowserWindow | null {
  try {
    const underlay = new BrowserWindow({
      x: Math.round(union.x),
      y: Math.round(union.y),
      width: Math.max(1, Math.round(union.width)),
      height: Math.max(1, Math.round(union.height)),
      show: false,
      frame: false,
      skipTaskbar: true,
      focusable: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      enableLargerThanScreen: true,
      alwaysOnTop: true,
      backgroundColor: "#ffffff",
    });
    underlay.showInactive();
    // The checked windows share the always-on-top band; raise them above the
    // underlay again so the underlay is strictly behind.
    return underlay;
  } catch {
    return null;
  }
}

/**
 * Dark-desktop rescue: when the first pass was uninformative (near-black
 * background made the frames match), re-measure over a bright underlay so
 * the verdict never depends on ambient desktop content. Adopts the rescue
 * verdict into `state` only when it beats the current worst.
 */
async function rescueUncertainVerdict(
  windows: Array<{ type: string; win: Electron.BrowserWindow }>,
  priorVisibility: Map<string, boolean>,
  union: Rect,
  anchor: { x: number; y: number },
  scaleX: number,
  scaleY: number,
  state: {
    results: StealthCheckStats[];
    worst: CaptureVerdictType;
    reason: string | null;
    worstWindow: string | null;
  },
): Promise<void> {
  const underlay = createStealthUnderlay(union);
  if (!underlay) return;
  try {
    for (const { win } of windows) {
      if (!win.isDestroyed() && win.isVisible()) win.moveTop();
    }
    const pass2 = await captureShownHiddenPair(
      windows,
      priorVisibility,
      windows.map((w) => w.type),
      anchor,
    );
    if (
      !pass2.shown ||
      !pass2.hidden ||
      pass2.captureError ||
      pass2.shown.displayId !== pass2.hidden.displayId
    ) {
      return;
    }
    const state2 = {
      results: [] as StealthCheckStats[],
      worst: VERDICT.PROTECTED as CaptureVerdictType,
      reason: null as string | null,
      worstWindow: null as string | null,
    };
    for (const { type, win } of windows) {
      compareWindow(type, win, pass2.shown, pass2.hidden, scaleX, scaleY, state2);
    }
    if (VERDICT_RANK[state2.worst] < VERDICT_RANK[state.worst]) {
      state.worst = state2.worst;
      state.reason = state2.reason;
      state.worstWindow = state2.worstWindow;
      state.results = state2.results;
    }
  } finally {
    try {
      underlay.destroy();
    } catch {
      /* already gone */
    }
  }
}

/**
 * Verify that the app's windows are truly invisible to screen capture.
 * Safe to call at any time; never throws.
 */
export async function runStealthCheck(
  getWindow: (type: string) => Electron.BrowserWindow | undefined,
): Promise<StealthCheckResult> {
  // Only on-screen overlays are worth verifying: a hidden window is not
  // leaking anything, and forcing one visible for the measurement would
  // flash a window the user never asked to see.
  const windows: Array<{ type: string; win: Electron.BrowserWindow }> = [];
  for (const type of CHECKED_WINDOW_TYPES) {
    const win = getWindow(type);
    if (win && !win.isDestroyed() && win.isVisible()) {
      windows.push({ type, win });
    }
  }

  if (windows.length === 0) {
    return {
      verdict: VERDICT.UNKNOWN,
      reason: "No overlay window was on screen to verify.",
      worstWindow: null,
      windows: [],
    };
  }

  const { union, priorVisibility } = collectWindowLayout(windows);
  const anchor = {
    x: union.x + Math.floor(union.width / 2),
    y: union.y + Math.floor(union.height / 2),
  };

  const { shown, hidden, captureError } = await captureShownHiddenPair(
    windows,
    priorVisibility,
    windows.map((w) => w.type),
    anchor,
  );

  if (!shown || !hidden || captureError) {
    return {
      verdict: VERDICT.UNKNOWN,
      reason: captureError
        ? `Screen capture failed during verification: ${captureError}`
        : "Screen capture returned no usable frame.",
      worstWindow: null,
      windows: [],
    };
  }
  if (shown.displayId !== hidden.displayId) {
    return {
      verdict: VERDICT.UNKNOWN,
      reason: "The two captures landed on different displays; measurement is meaningless.",
      worstWindow: null,
      windows: [],
    };
  }

  // The thumbnail is the full display scaled to the requested physical size,
  // so DIP → pixel is a uniform factor.
  const display = screen.getDisplayNearestPoint(anchor);
  const scaleX = shown.width / display.size.width;
  const scaleY = shown.height / display.size.height;

  const state = {
    results: [] as StealthCheckStats[],
    worst: VERDICT.PROTECTED as CaptureVerdictType,
    reason: null as string | null,
    worstWindow: null as string | null,
  };
  for (const { type, win } of windows) {
    compareWindow(type, win, shown, hidden, scaleX, scaleY, state);
  }

  if (state.worst === VERDICT.UNCERTAIN) {
    await rescueUncertainVerdict(windows, priorVisibility, union, anchor, scaleX, scaleY, state);
  }

  return {
    verdict: state.worst,
    reason: state.reason,
    worstWindow: state.worstWindow,
    windows: state.results,
  };
}
