'use strict';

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

const BYTES_PER_PIXEL = 4;

/** Below this fraction of differing pixels, the capture could not see us. */
const PROTECTED_MAX_DIFF_RATIO = 0.02;
/** Above this, an opaque UI panel is plainly present in the frame. */
const UNPROTECTED_MIN_DIFF_RATIO = 0.2;

/**
 * Per-channel slack. Screen captures go through scaling and colour conversion,
 * so identical pixels rarely arrive byte-identical.
 */
const CHANNEL_TOLERANCE = 8;

/** A channel value at or below this counts as black. */
const NEAR_BLACK_CHANNEL_MAX = 24;
/** How much of the shown crop must be black to read as a WDA_MONITOR box. */
const SHOWN_NEAR_BLACK_MIN_RATIO = 0.95;
/** Above this much black in the hidden crop, the desktop itself is dark. */
const HIDDEN_NEAR_BLACK_MAX_RATIO = 0.5;

/** Mask alpha at or below this means "the overlay paints nothing here". */
const MASK_MIN_ALPHA = 16;

const VERDICT = Object.freeze({
  /** Capture cannot see the overlay. */
  PROTECTED: 'protected',
  /** Overlay is in the frame but unreadable -- the black-box fallback. */
  DEGRADED: 'degraded',
  /** Overlay is visible to anything capturing the screen. */
  UNPROTECTED: 'unprotected',
  /** Measurement was inconclusive. Not a pass. */
  UNCERTAIN: 'uncertain',
  /** Measurement could not be taken at all. Not a pass. */
  UNKNOWN: 'unknown'
});

function assertBitmap(value, name) {
  const isBytes = Buffer.isBuffer(value) || value instanceof Uint8Array;
  if (!isBytes) {
    throw new TypeError(`${name} must be a Buffer of BGRA bytes`);
  }
  if (value.length % BYTES_PER_PIXEL !== 0) {
    throw new RangeError(
      `${name} length ${value.length} is not a whole number of BGRA pixels`
    );
  }
}

function isNearBlack(bitmap, offset, threshold) {
  return (
    bitmap[offset] <= threshold &&
    bitmap[offset + 1] <= threshold &&
    bitmap[offset + 2] <= threshold
  );
}

/**
 * Count how many pixels differ between two crops of the same rect.
 *
 * @param {Buffer|Uint8Array} shown  crop captured with the overlay visible
 * @param {Buffer|Uint8Array} hidden crop captured with the overlay hidden
 * @param {{mask?: Buffer|Uint8Array, channelTolerance?: number,
 *          nearBlackChannelMax?: number, maskMinAlpha?: number}} [options]
 *   `mask` is the overlay's own rendered bitmap. Its alpha channel restricts
 *   the comparison to pixels the overlay actually paints, which matters
 *   because the overlay window is mostly transparent -- an unprotected panel
 *   covering a quarter of the window would otherwise read as a 25% diff and
 *   land in the uncertain band instead of failing outright.
 * @returns {{pixels: number, comparedPixels: number, differingPixels: number,
 *            differingRatio: number, shownNearBlackRatio: number,
 *            hiddenNearBlackRatio: number, maskApplied: boolean}}
 */
function compareFrames(shown, hidden, options = {}) {
  assertBitmap(shown, 'shown');
  assertBitmap(hidden, 'hidden');

  if (shown.length !== hidden.length) {
    throw new RangeError(
      `shown (${shown.length}) and hidden (${hidden.length}) crops must be the ` +
      'same length; they describe the same rect'
    );
  }

  const tolerance = Number.isFinite(options.channelTolerance)
    ? options.channelTolerance
    : CHANNEL_TOLERANCE;
  const nearBlackMax = Number.isFinite(options.nearBlackChannelMax)
    ? options.nearBlackChannelMax
    : NEAR_BLACK_CHANNEL_MAX;
  const maskMinAlpha = Number.isFinite(options.maskMinAlpha)
    ? options.maskMinAlpha
    : MASK_MIN_ALPHA;

  const pixels = shown.length / BYTES_PER_PIXEL;

  let mask = null;
  if (options.mask) {
    assertBitmap(options.mask, 'mask');
    if (options.mask.length === shown.length) {
      // A mask that selects nothing is useless -- an overlay that paints no
      // opaque pixel cannot leak one. Fall back to the whole rect rather than
      // reporting a vacuous pass.
      for (let i = 0; i < pixels; i += 1) {
        if (options.mask[i * BYTES_PER_PIXEL + 3] > maskMinAlpha) {
          mask = options.mask;
          break;
        }
      }
    }
  }

  let comparedPixels = 0;
  let differingPixels = 0;
  let shownNearBlack = 0;
  let hiddenNearBlack = 0;

  for (let i = 0; i < pixels; i += 1) {
    const offset = i * BYTES_PER_PIXEL;

    if (mask && mask[offset + 3] <= maskMinAlpha) {
      continue;
    }
    comparedPixels += 1;

    if (isNearBlack(shown, offset, nearBlackMax)) {
      shownNearBlack += 1;
    }
    if (isNearBlack(hidden, offset, nearBlackMax)) {
      hiddenNearBlack += 1;
    }

    // Blue, green, red. Alpha is ignored: screen captures report it opaque
    // regardless of what the window underneath was doing.
    const differs =
      Math.abs(shown[offset] - hidden[offset]) > tolerance ||
      Math.abs(shown[offset + 1] - hidden[offset + 1]) > tolerance ||
      Math.abs(shown[offset + 2] - hidden[offset + 2]) > tolerance;

    if (differs) {
      differingPixels += 1;
    }
  }

  const ratio = (n) => (comparedPixels === 0 ? 0 : n / comparedPixels);

  return {
    pixels,
    comparedPixels,
    differingPixels,
    differingRatio: ratio(differingPixels),
    shownNearBlackRatio: ratio(shownNearBlack),
    hiddenNearBlackRatio: ratio(hiddenNearBlack),
    maskApplied: mask !== null
  };
}

/**
 * Turn measurements into a verdict.
 *
 * Every ambiguous or malformed input resolves to `uncertain` or `unknown`,
 * never `protected`. The operator is about to decide whether to share their
 * screen on the strength of this answer.
 *
 * @param {ReturnType<typeof compareFrames>} stats
 * @returns {{verdict: string, reason: string | null}}
 */
function classifyCaptureVerdict(stats) {
  const comparedPixels = Number(stats?.comparedPixels);
  const differingRatio = Number(stats?.differingRatio);
  const shownNearBlackRatio = Number(stats?.shownNearBlackRatio ?? 0);
  const hiddenNearBlackRatio = Number(stats?.hiddenNearBlackRatio ?? 0);

  if (!Number.isFinite(comparedPixels) || comparedPixels <= 0) {
    return {
      verdict: VERDICT.UNKNOWN,
      reason: 'No pixels were compared, so nothing was measured.'
    };
  }
  if (!Number.isFinite(differingRatio)) {
    return {
      verdict: VERDICT.UNKNOWN,
      reason: 'The frame comparison produced no usable measurement.'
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
          'Both captures are almost entirely dark, so matching frames prove ' +
          'nothing. Re-run the check over lighter content behind the overlay.'
      };
    }
    return {
      verdict: VERDICT.PROTECTED,
      reason: null
    };
  }

  if (
    shownNearBlackRatio >= SHOWN_NEAR_BLACK_MIN_RATIO &&
    hiddenNearBlackRatio <= HIDDEN_NEAR_BLACK_MAX_RATIO
  ) {
    return {
      verdict: VERDICT.DEGRADED,
      reason:
        'The overlay appears in the capture as a solid black rectangle. Its ' +
        'contents are unreadable, but its presence and position are visible.'
    };
  }

  if (differingRatio > UNPROTECTED_MIN_DIFF_RATIO) {
    return {
      verdict: VERDICT.UNPROTECTED,
      reason:
        `${Math.round(differingRatio * 100)}% of the overlay's pixels are ` +
        'present in the capture. Anyone receiving this screen can see it.'
    };
  }

  return {
    verdict: VERDICT.UNCERTAIN,
    reason:
      `${Math.round(differingRatio * 100)}% of pixels differ -- too many for a ` +
      'clean pass, too few for an opaque panel. Moving content behind the ' +
      'overlay causes this; re-run the check.'
  };
}

/**
 * Compare two crops and classify the result in one call.
 *
 * @param {Buffer|Uint8Array} shown
 * @param {Buffer|Uint8Array} hidden
 * @param {Parameters<typeof compareFrames>[2]} [options]
 * @returns {{verdict: string, reason: string | null, stats: ReturnType<typeof compareFrames>}}
 */
function verifyFrames(shown, hidden, options = {}) {
  const stats = compareFrames(shown, hidden, options);
  return { ...classifyCaptureVerdict(stats), stats };
}

module.exports = {
  compareFrames,
  classifyCaptureVerdict,
  verifyFrames,
  VERDICT,
  BYTES_PER_PIXEL,
  PROTECTED_MAX_DIFF_RATIO,
  UNPROTECTED_MIN_DIFF_RATIO,
  CHANNEL_TOLERANCE,
  NEAR_BLACK_CHANNEL_MAX
};
