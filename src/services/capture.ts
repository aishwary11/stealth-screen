/**
 * Screen Capture Service — captures screenshots for OCR processing.
 * TypeScript rewrite with proper type annotations.
 */

import { desktopCapturer, screen } from 'electron';

interface Display {
  id: number;
  bounds: Electron.Rectangle;
  size: Electron.Size;
  scaleFactor: number;
  rotation: number;
  touchSupport: string;
}

interface CaptureOptions {
  displayId?: number;
  area?: { x: number; y: number; width: number; height: number };
}

interface CaptureResult {
  imageBuffer: Buffer | null;
  mimeType?: string;
}

export class CaptureService {
  private isProcessing: boolean;

  constructor() {
    this.isProcessing = false;
  }

  listDisplays(): { success: boolean; displays?: Display[]; error?: string } {
    try {
      const displays = screen.getAllDisplays().map(d => ({
        id: d.id,
        bounds: d.bounds,
        size: d.size,
        scaleFactor: d.scaleFactor,
        rotation: d.rotation,
        touchSupport: d.touchSupport || 'unknown'
      }));
      return { success: true, displays };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  }

  /**
   * Capture screenshot and return an image buffer.
   */
  async captureAndProcess(options: CaptureOptions = {}): Promise<CaptureResult> {
    if (this.isProcessing) throw new Error('Capture already in progress');
    this.isProcessing = true;

    try {
      const sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: 1280, height: 720 }
      });

    process.stderr.write('[Capture] Starting capture, sources found: ' + sources.length + '\n');
    if (sources.length === 0) {
      throw new Error('No screen sources available');
    }

      const source = options.displayId
        ? sources.find(s => s.display_id === String(options.displayId))
        : sources[0];

      if (!source) {
        throw new Error('Requested display not found');
      }

      const thumbnail = source.thumbnail;
      if (thumbnail.isEmpty()) {
        throw new Error('Failed to capture screen');
      }

      const imageBuffer = thumbnail.toJPEG(80);
      process.stderr.write('[Capture] Screenshot captured: ' + imageBuffer.length + ' bytes, display=' + source.display_id + '\n');
      return {
        imageBuffer,
        mimeType: 'image/jpeg'
      };
    } finally {
      this.isProcessing = false;
    }
  }
}

export default new CaptureService();
