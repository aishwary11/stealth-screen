/**
 * Screen Capture Service — captures the display the overlay sits on at native
 * resolution and hands Gemini a sharp PNG for image analysis.
 */

import { desktopCapturer, screen } from "electron";

const MAX_CAPTURE_EDGE = 2560; // Long-edge cap: keeps text legible without huge uploads
const BLANK_RETRY_DELAY_MS = 400; // First paint after boot/display change can be black
const BLACK_MEAN_LUMA = 6; // 0..255 — below this a frame is suspicious
const TINY_FRAME_BYTES = 8000; // A real desktop frame never encodes this small

interface Display {
  id: number;
  bounds: Electron.Rectangle;
  size: Electron.Size;
  scaleFactor: number;
  rotation: number;
  touchSupport: string;
}

interface CapturePoint {
  x: number;
  y: number;
}

interface CaptureOptions {
  displayId?: number;
  /** Screen point the capture should center on (the overlay's own center). */
  anchorPoint?: CapturePoint;
}

interface CaptureResult {
  imageBuffer: Buffer | null;
  mimeType?: string;
}

interface Frame {
  buffer: Buffer | null;
  width: number;
  height: number;
  blank: boolean;
}

let isProcessing = false;

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function listDisplays(): { success: boolean; displays?: Display[]; error?: string } {
  try {
    const displays = screen.getAllDisplays().map((d) => ({
      id: d.id,
      bounds: d.bounds,
      size: d.size,
      scaleFactor: d.scaleFactor,
      rotation: d.rotation,
      touchSupport: d.touchSupport || "unknown",
    }));
    return { success: true, displays };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
}

/** Target display: explicit id, else the display under the overlay, else primary. */
function resolveDisplay(options: CaptureOptions): Electron.Display {
  const primary = screen.getPrimaryDisplay();
  try {
    if (typeof options.displayId === "number") {
      return screen.getAllDisplays().find((d) => d.id === options.displayId) || primary;
    }
    if (options.anchorPoint) {
      return screen.getDisplayNearestPoint({
        x: Math.round(options.anchorPoint.x),
        y: Math.round(options.anchorPoint.y),
      });
    }
  } catch (_error) {
    /* fall through to the primary display */
  }
  return primary;
}

/** Requested thumbnail size: the display's native pixels, capped on the long edge. */
function captureSizeFor(display: Electron.Display): Electron.Size {
  const scale = display.scaleFactor > 0 ? display.scaleFactor : 1;
  let width = Math.max(1, Math.round(display.size.width * scale));
  let height = Math.max(1, Math.round(display.size.height * scale));
  const longest = Math.max(width, height);
  if (longest > MAX_CAPTURE_EDGE) {
    const ratio = MAX_CAPTURE_EDGE / longest;
    width = Math.max(1, Math.round(width * ratio));
    height = Math.max(1, Math.round(height * ratio));
  }
  return { width, height };
}

/**
 * Pick the source that belongs to the target display. Never silently accept an
 * unmatched first source when a properly identified one exists — that fallback
 * is how black frames from a stale display entry reached the model.
 */
function pickSource(
  sources: Electron.DesktopCapturerSource[],
  display: Electron.Display,
  size: Electron.Size,
): { source: Electron.DesktopCapturerSource; matchedBy: string } {
  const byId = sources.find((s) => s.display_id === String(display.id));
  if (byId) return { source: byId, matchedBy: "display_id" };

  const bySize = sources.find((s) => {
    const thumb = s.thumbnail.getSize();
    return thumb.width === size.width && thumb.height === size.height;
  });
  if (bySize) return { source: bySize, matchedBy: "size" };

  const identified = sources.find((s) => s.display_id);
  if (identified) return { source: identified, matchedBy: "identified" };

  return { source: sources[0], matchedBy: "first" };
}

/** True when a frame carries no usable content (all-black first paint). */
function looksBlank(image: Electron.NativeImage, byteLength: number): boolean {
  try {
    if (image.isEmpty()) return true;
    const sample = image.resize({ width: 64, height: 64, quality: "good" }).toBitmap();
    let sum = 0;
    let samples = 0;
    for (let i = 0; i + 3 < sample.length; i += 4) {
      sum += (sample[i] + sample[i + 1] + sample[i + 2]) / 3;
      samples++;
    }
    const mean = samples > 0 ? sum / samples : 0;
    return mean < BLACK_MEAN_LUMA && byteLength < TINY_FRAME_BYTES;
  } catch (error) {
    console.error("[Capture] frame could not be inspected:", error);
    return false; // A frame we cannot decode is not grounds for rejecting it
  }
}

async function grabFrame(display: Electron.Display, size: Electron.Size): Promise<Frame> {
  const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: size });
  if (sources.length === 0) {
    throw new Error("No screen sources available");
  }

  const { source, matchedBy } = pickSource(sources, display, size);
  const image = source.thumbnail;
  const buffer = image.isEmpty() ? null : image.toPNG();
  const actual = image.getSize();

  process.stderr.write(
    "[Capture] display=" +
      display.id +
      " request=" +
      size.width +
      "x" +
      size.height +
      " matched=" +
      matchedBy +
      " actual=" +
      actual.width +
      "x" +
      actual.height +
      " bytes=" +
      (buffer ? buffer.length : 0) +
      String.fromCharCode(10),
  );

  const blank = buffer ? looksBlank(image, buffer.length) : true;
  return {
    buffer,
    width: actual.width,
    height: actual.height,
    blank,
  };
}

export async function captureAndProcess(options: CaptureOptions = {}): Promise<CaptureResult> {
  if (isProcessing) throw new Error("Capture already in progress");
  isProcessing = true;

  try {
    const display = resolveDisplay(options);
    const size = captureSizeFor(display);

    let frame = await grabFrame(display, size);
    if (frame.blank) {
      // One fresh pass: desktopCapturer can return a black first frame.
      await delay(BLANK_RETRY_DELAY_MS);
      frame = await grabFrame(display, size);
    }

    if (!frame.buffer) {
      throw new Error("Screen capture returned an empty frame");
    }
    if (frame.blank) {
      throw new Error(
        "Screen capture came back black — check screen-recording permission, then retry",
      );
    }

    return { imageBuffer: frame.buffer, mimeType: "image/png" };
  } finally {
    isProcessing = false;
  }
}

export default { listDisplays, captureAndProcess };
