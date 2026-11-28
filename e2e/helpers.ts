import type { Page } from '@playwright/test';

/** WebCodecs support differs per engine (e.g. no H.264 encoder in some builds). */
export async function canEncode(page: Page, codec: string): Promise<boolean> {
  return page.evaluate(async (c) => {
    if (typeof VideoEncoder === 'undefined') return false;
    try {
      return !!(await VideoEncoder.isConfigSupported({ codec: c, width: 320, height: 180, bitrate: 1_000_000, framerate: 24 })).supported;
    } catch {
      return false;
    }
  }, codec);
}

