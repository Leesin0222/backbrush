import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { bytesSource, containerFps } from '../src/engine/container';

const fps = (path: string) => containerFps(bytesSource(new Uint8Array(readFileSync(path))));

describe('container frame rate', () => {
  it('reads MP4 with moov at the end', async () => expect(await fps('tests/fixtures/fps30.mp4')).toBe(30));
  it('reads faststart MP4 at NTSC rates', async () => expect(await fps('tests/fixtures/fps2997-faststart.mp4')).toBeCloseTo(29.97, 2));
  it('reads WebM', async () => {
    expect(await fps('tests/fixtures/fps25.webm')).toBe(25);
    expect(await fps('e2e/fixtures/clip.webm')).toBe(24);
  });
  it('falls back to block timestamps when DefaultDuration is missing', async () => {
    const bytes = new Uint8Array(readFileSync('tests/fixtures/fps25.webm'));
    // rename the DefaultDuration element (0x23E383) so the parser can't see it
    let found = 0;
    for (let i = 0; i < bytes.length - 2; i++)
      if (bytes[i] === 0x23 && bytes[i + 1] === 0xe3 && bytes[i + 2] === 0x83) {
        bytes[i + 2] = 0x84;
        found++;
      }
    expect(found).toBeGreaterThan(0);
    expect(await containerFps(bytesSource(bytes))).toBeCloseTo(25, 0);
  });
  it('reads Matroska', async () => expect(await fps('tests/fixtures/fps15.mkv')).toBe(15));
  it('returns 0 for things that are not video containers', async () => {
    expect(await fps('e2e/fixtures/alpha.png')).toBe(0);
    expect(await containerFps(bytesSource(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0xff])))).toBe(0);
  });
});
