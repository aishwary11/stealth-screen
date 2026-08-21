'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  compareFrames,
  classifyCaptureVerdict,
  verifyFrames,
  VERDICT,
  PROTECTED_MAX_DIFF_RATIO,
  UNPROTECTED_MIN_DIFF_RATIO
} = require('../src/core/stealth-verify');

const BLACK = [0, 0, 0, 255];
const DESKTOP = [90, 120, 160, 255];
const PANEL = [240, 240, 240, 255];

/** Build a BGRA bitmap from a list of [b, g, r, a] pixels. */
function bitmap(pixels) {
  const buf = Buffer.alloc(pixels.length * 4);
  pixels.forEach(([b, g, r, a], i) => {
    buf[i * 4] = b;
    buf[i * 4 + 1] = g;
    buf[i * 4 + 2] = r;
    buf[i * 4 + 3] = a ?? 255;
  });
  return buf;
}

/** `count` identical pixels. */
function solid(count, pixel) {
  return bitmap(Array.from({ length: count }, () => pixel));
}

/** `total` desktop pixels, the first `differing` of which are panel pixels. */
function partiallyCovered(total, differing, cover = PANEL) {
  return bitmap(
    Array.from({ length: total }, (_, i) => (i < differing ? cover : DESKTOP))
  );
}

test('identical frames mean the capture could not see the overlay', () => {
  const frame = solid(100, DESKTOP);
  const stats = compareFrames(frame, Buffer.from(frame));

  assert.equal(stats.differingPixels, 0);
  assert.equal(stats.differingRatio, 0);
  assert.equal(classifyCaptureVerdict(stats).verdict, VERDICT.PROTECTED);
});

test('an overlay visible across the whole rect is unprotected', () => {
  const shown = solid(100, PANEL);
  const hidden = solid(100, DESKTOP);
  const stats = compareFrames(shown, hidden);

  assert.equal(stats.differingRatio, 1);
  assert.equal(classifyCaptureVerdict(stats).verdict, VERDICT.UNPROTECTED);
});

test('half the rect differing is unprotected', () => {
  const stats = compareFrames(partiallyCovered(100, 50), solid(100, DESKTOP));

  assert.ok(stats.differingRatio > UNPROTECTED_MIN_DIFF_RATIO);
  assert.equal(classifyCaptureVerdict(stats).verdict, VERDICT.UNPROTECTED);
});

test('a sparse diff is uncertain rather than a pass or a failure', () => {
  // 10% differing: too much for a clean pass, too little to be an opaque
  // panel. Live desktop content behind the overlay produces this.
  const stats = compareFrames(partiallyCovered(100, 10), solid(100, DESKTOP));

  assert.ok(stats.differingRatio > PROTECTED_MAX_DIFF_RATIO);
  assert.ok(stats.differingRatio < UNPROTECTED_MIN_DIFF_RATIO);
  assert.equal(classifyCaptureVerdict(stats).verdict, VERDICT.UNCERTAIN);
});

test('a black rectangle where the overlay sits is degraded, not unprotected', () => {
  // The WDA_MONITOR fallback on pre-2004 Windows 10: the window is present in
  // the captured frame as a solid black box.
  const stats = compareFrames(solid(100, BLACK), solid(100, DESKTOP));
  const { verdict, reason } = classifyCaptureVerdict(stats);

  assert.equal(stats.shownNearBlackRatio, 1);
  assert.equal(verdict, VERDICT.DEGRADED);
  assert.match(reason, /black/i);
});

test('two identical all-black frames are uncertain, not a false pass', () => {
  // A dark wallpaper behind the overlay would otherwise read as "protected"
  // for the wrong reason: the frames match because everything is black.
  const frame = solid(100, BLACK);
  const { verdict, reason } = classifyCaptureVerdict(
    compareFrames(frame, Buffer.from(frame))
  );

  assert.equal(verdict, VERDICT.UNCERTAIN);
  assert.match(reason, /dark/i);
});

test('per-channel rounding noise is not counted as a difference', () => {
  const shown = solid(100, [90, 120, 160, 255]);
  const hidden = solid(100, [94, 116, 165, 255]);

  assert.equal(compareFrames(shown, hidden).differingPixels, 0);
});

test('a difference beyond the channel tolerance is counted', () => {
  const shown = solid(100, [90, 120, 160, 255]);
  const hidden = solid(100, [90, 120, 200, 255]);

  assert.equal(compareFrames(shown, hidden).differingPixels, 100);
});

test('an alpha mask restricts the comparison to the overlay pixels', () => {
  // The overlay window is transparent apart from its panel. Without a mask, a
  // panel covering 15% of the window reads as a 15% diff and lands in the
  // uncertain band. Masked to where the overlay actually paints, every
  // compared pixel differs and it fails outright -- which is the truth.
  const shown = partiallyCovered(100, 15);
  const hidden = solid(100, DESKTOP);
  const mask = bitmap(
    Array.from({ length: 100 }, (_, i) => (i < 15 ? [0, 0, 0, 255] : [0, 0, 0, 0]))
  );

  const unmasked = compareFrames(shown, hidden);
  assert.equal(unmasked.differingRatio, 0.15);
  assert.equal(classifyCaptureVerdict(unmasked).verdict, VERDICT.UNCERTAIN);

  const masked = compareFrames(shown, hidden, { mask });
  assert.equal(masked.comparedPixels, 15);
  assert.equal(masked.differingRatio, 1);
  assert.equal(classifyCaptureVerdict(masked).verdict, VERDICT.UNPROTECTED);
});

test('a fully transparent mask falls back to comparing every pixel', () => {
  const shown = solid(100, PANEL);
  const hidden = solid(100, DESKTOP);
  const mask = solid(100, [0, 0, 0, 0]);

  const stats = compareFrames(shown, hidden, { mask });

  assert.equal(stats.comparedPixels, 100);
  assert.equal(stats.maskApplied, false);
});

test('mismatched frame sizes throw rather than compare garbage', () => {
  assert.throws(
    () => compareFrames(solid(100, DESKTOP), solid(64, DESKTOP)),
    /same length/i
  );
});

test('a non-buffer frame throws', () => {
  assert.throws(() => compareFrames(null, solid(4, DESKTOP)), /Buffer/i);
  assert.throws(() => compareFrames(solid(4, DESKTOP), 'nope'), /Buffer/i);
});

test('an empty comparison is unknown, never protected', () => {
  const { verdict } = classifyCaptureVerdict(compareFrames(Buffer.alloc(0), Buffer.alloc(0)));

  assert.equal(verdict, VERDICT.UNKNOWN);
});

test('classifyCaptureVerdict tolerates malformed stats without claiming protection', () => {
  for (const stats of [undefined, null, {}, { differingRatio: NaN, comparedPixels: 10 }]) {
    const { verdict } = classifyCaptureVerdict(stats);
    assert.notEqual(verdict, VERDICT.PROTECTED, 'malformed stats must never pass');
  }
});

test('verifyFrames returns the verdict, the reason and the measurements', () => {
  const result = verifyFrames(solid(100, PANEL), solid(100, DESKTOP));

  assert.equal(result.verdict, VERDICT.UNPROTECTED);
  assert.ok(result.reason);
  assert.equal(result.stats.differingRatio, 1);
});
