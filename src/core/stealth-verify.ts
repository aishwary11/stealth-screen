"use strict";

/**
 * Proof that capture stealth holds, rather than an assertion that it does.
 *
 * The app captures its own screen twice -- once with the overlay shown, once
 * with it hidden -- and crops both frames to the overlay's rect. If content
 * protection works, our own capture cannot see the overlay either, so the two
 * crops are identical. If it does not, the overlay's pixels show up in the
 * shown frame.
 *
 * This module is the pure half: buffers in, verdict out. No Electron, no I/O.
 * `src/core/stealth.js` does the capturing and calls in here.
 */

export const BYTES_PER_PIXEL = 4;

/** Below this fraction of differing pixels, the capture could not see us. */
export const PROTECTED_MAX_DIFF_RATIO = 0.02;
/** Above this, an opaque UI panel is plainly present in the frame. */
export const UNPROTECTED_MIN_DIFF_RATIO = 0.2;

/**
 * Per-channel slack. Screen captures go through scaling and colour conversion,
 * so identical pixels rarely arrive byte-identical.
 */
export const CHANNEL_TOLERANCE = 8;

/** A channel value at or below this counts as black. */
const NEAR_BLACK_CHANNEL_MAX = 24;
/** How much of the shown crop must be black to read as a WDA_MONITOR box. */
const SHOWN_NEAR_BLACK_MIN_RATIO = 0.95;
/** Above this much black in the hidden crop, the desktop itself is dark. */
const HIDDEN_NEAR_BLACK_MAX_RATIO = 0.5;

/** Mask alpha at or below this means "the overlay paints nothing here". */
const MASK_MIN_ALPHA = 16;

export const VERDICT = Object.freeze({
  /** Capture cannot see the overlay. */
  PROTECTED: "protected",
  /** Overlay is in the frame but unreadable -- the black-box fallback. */
  DEGRADED: "degraded",
  /** Overlay is visible to anything capturing the screen. */
  UNPROTECTED: "unprotected",
  /** Measurement was inconclusive. Not a pass. */
  UNCERTAIN: "uncertain",
  /** Measurement could not be taken at all. Not a pass. */
  UNKNOWN: "unknown",
} as const);

export type CaptureVerdictType = (typeof VERDICT)[keyof typeof VERDICT];

type BitmapLike = Buffer | Uint8Array;

interface CompareOptions {
  mask?: BitmapLike;
  channelTolerance?: number;
  nearBlackChannelMax?: number;
  maskMinAlpha?: number;
}

export interface CompareStats {
  pixels: number;
  comparedPixels: number;
  differingPixels: number;
  differingRatio: number;
  shownNearBlackRatio: number;
  hiddenNearBlackRatio: number;
  maskApplied: boolean;
}

export interface CaptureVerdictResult {
  verdict: CaptureVerdictType;
  reason: string | null;
}

export interface VerifyResult extends CaptureVerdictResult {
  stats: CompareStats;
}

function assertBitmap(value: BitmapLike, name: string): void {
  const isBytes = Buffer.isBuffer(value) || value instanceof Uint8Array;
  if (!isBytes) {
    throw new TypeError(`${name} must be a Buffer of BGRA bytes`);
  }
  if (value.length % BYTES_PER_PIXEL !== 0) {
    throw new RangeError(`${name} length ${value.length} is not a whole number of BGRA pixels`);
  }
}

function isNearBlack(bitmap: BitmapLike, offset: number, threshold: number): boolean {
  return (
    bitmap[offset] <= threshold &&
    bitmap[offset + 1] <= threshold &&
    bitmap[offset + 2] <= threshold
  );
}

/** Thresholds resolved from the caller's options, with defaults applied. */
function resolveThresholds(options: CompareOptions) {
  const pick = (value: number | undefined, fallback: number): number =>
    Number.isFinite(value) ? (value as number) : fallback;
  return {
    tolerance: pick(options.channelTolerance, CHANNEL_TOLERANCE),
    nearBlackMax: pick(options.nearBlackChannelMax, NEAR_BLACK_CHANNEL_MAX),
    maskMinAlpha: pick(options.maskMinAlpha, MASK_MIN_ALPHA),
  };
}

/**
 * A mask that selects nothing is useless -- an overlay that paints no opaque
 * pixel cannot leak one. Fall back to the whole rect rather than reporting a
 * vacuous pass.
 */
function resolveMask(
  mask: BitmapLike | undefined,
  shownLength: number,
  maskMinAlpha: number,
): BitmapLike | null {
  if (!mask) return null;
  assertBitmap(mask, "mask");
  if (mask.length !== shownLength) return null;
  for (let offset = 3; offset < mask.length; offset += BYTES_PER_PIXEL) {
    if (mask[offset] > maskMinAlpha) return mask;
  }
  return null;
}

/** One pixel's contribution: does it differ, and how dark is each frame? */
function comparePixel(
  shown: BitmapLike,
  hidden: BitmapLike,
  offset: number,
  tolerance: number,
  nearBlackMax: number,
) {
  const differs =
    Math.abs(shown[offset] - hidden[offset]) > tolerance ||
    Math.abs(shown[offset + 1] - hidden[offset + 1]) > tolerance ||
    Math.abs(shown[offset + 2] - hidden[offset + 2]) > tolerance;
  return {
    differs,
    shownNearBlack: isNearBlack(shown, offset, nearBlackMax),
    hiddenNearBlack: isNearBlack(hidden, offset, nearBlackMax),
  };
}

/**
 * Count how many pixels differ between two crops of the same rect.
 */
export function compareFrames(
  shown: BitmapLike,
  hidden: BitmapLike,
  options: CompareOptions = {},
): CompareStats {
  assertBitmap(shown, "shown");
  assertBitmap(hidden, "hidden");

  if (shown.length !== hidden.length) {
    throw new RangeError(
      `shown (${shown.length}) and hidden (${hidden.length}) crops must be the ` +
        "same length; they describe the same rect",
    );
  }

  const { tolerance, nearBlackMax, maskMinAlpha } = resolveThresholds(options);
  const pixels = shown.length / BYTES_PER_PIXEL;
  const mask = resolveMask(options.mask, shown.length, maskMinAlpha);

  let comparedPixels = 0;
  let differingPixels = 0;
  let shownNearBlack = 0;
  let hiddenNearBlack = 0;

  for (let i = 0; i < pixels; i += 1) {
    const offset = i * BYTES_PER_PIXEL;
    if (mask && mask[offset + 3] <= maskMinAlpha) continue;

    comparedPixels += 1;
    // Blue, green, red. Alpha is ignored: screen captures report it opaque
    // regardless of what the window underneath was doing.
    const pixel = comparePixel(shown, hidden, offset, tolerance, nearBlackMax);
    if (pixel.differs) {
      differingPixels += 1;
    }
    if (pixel.shownNearBlack) {
      shownNearBlack += 1;
    }
    if (pixel.hiddenNearBlack) {
      hiddenNearBlack += 1;
    }
  }

  const ratio = (n: number): number => (comparedPixels === 0 ? 0 : n / comparedPixels);

  return {
    pixels,
    comparedPixels,
    differingPixels,
    differingRatio: ratio(differingPixels),
    shownNearBlackRatio: ratio(shownNearBlack),
    hiddenNearBlackRatio: ratio(hiddenNearBlack),
    maskApplied: mask !== null,
  };
}

/**
 * Turn measurements into a verdict.
 *
 * Every ambiguous or malformed input resolves to `uncertain` or `unknown`,
 * never `protected`. The operator is about to decide whether to share their
 * screen on the strength of this answer.
 */
export function classifyCaptureVerdict(stats: CompareStats): CaptureVerdictResult {
  const comparedPixels = Number(stats?.comparedPixels);
  const differingRatio = Number(stats?.differingRatio);
  const shownNearBlackRatio = Number(stats?.shownNearBlackRatio ?? 0);
  const hiddenNearBlackRatio = Number(stats?.hiddenNearBlackRatio ?? 0);

  if (!Number.isFinite(comparedPixels) || comparedPixels <= 0) {
    return {
      verdict: VERDICT.UNKNOWN,
      reason: "No pixels were compared, so nothing was measured.",
    };
  }
  if (!Number.isFinite(differingRatio)) {
    return {
      verdict: VERDICT.UNKNOWN,
      reason: "The frame comparison produced no usable measurement.",
    };
  }

  if (differingRatio < PROTECTED_MAX_DIFF_RATIO) {
    if (
      shownNearBlackRatio >= SHOWN_NEAR_BLACK_MIN_RATIO &&
      hiddenNearBlackRatio >= SHOWN_NEAR_BLACK_MIN_RATIO
    ) {
      return {
        verdict: VERDICT.UNCERTAIN,
        reason:
          "Both captures are almost entirely dark, so matching frames prove " +
          "nothing. Re-run the check over lighter content behind the overlay.",
      };
    }
    return {
      verdict: VERDICT.PROTECTED,
      reason: null,
    };
  }

  if (
    shownNearBlackRatio >= SHOWN_NEAR_BLACK_MIN_RATIO &&
    hiddenNearBlackRatio <= HIDDEN_NEAR_BLACK_MAX_RATIO
  ) {
    return {
      verdict: VERDICT.DEGRADED,
      reason:
        "The overlay appears in the capture as a solid black rectangle. Its " +
        "contents are unreadable, but its presence and position are visible.",
    };
  }

  if (differingRatio > UNPROTECTED_MIN_DIFF_RATIO) {
    return {
      verdict: VERDICT.UNPROTECTED,
      reason:
        `${Math.round(differingRatio * 100)}% of the overlay's pixels are ` +
        "present in the capture. Anyone receiving this screen can see it.",
    };
  }

  return {
    verdict: VERDICT.UNCERTAIN,
    reason:
      `${Math.round(differingRatio * 100)}% of pixels differ -- too many for a ` +
      "clean pass, too few for an opaque panel. Moving content behind the " +
      "overlay causes this; re-run the check.",
  };
}

/**
 * Compare two crops and classify the result in one call.
 */
export function verifyFrames(
  shown: BitmapLike,
  hidden: BitmapLike,
  options: CompareOptions = {},
): VerifyResult {
  const stats = compareFrames(shown, hidden, options);
  return { ...classifyCaptureVerdict(stats), stats };
}
