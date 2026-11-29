import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { bytesSource } from '../src/engine/container';
import { demuxVideo } from '../src/engine/demux';

const open = (path: string) => demuxVideo(bytesSource(new Uint8Array(readFileSync(path))));

describe('demux', () => {
  it('MP4 (moov at end): H.264 samples with a keyframe first', async () => {
    const t = (await open('tests/fixtures/fps30.mp4'))!;
    expect(t.codec).toMatch(/^avc1\.[0-9a-f]{6}$/);
    expect(t.description?.[0]).toBe(1); // avcC version
    expect([t.width, t.height]).toEqual([64, 36]);
    expect(t.samples).toHaveLength(15);
    expect(t.samples[0].key).toBe(true);
    const pts = t.samples.map((s) => s.pts).sort((a, b) => a - b);
    expect(pts[0]).toBe(0);
    expect(pts[14]).toBeCloseTo(14 * (1e6 / 30), -2);
  });

  it('MP4 with B-frames: decode order differs from presentation order', async () => {
    const t = (await open('tests/fixtures/bframes.mp4'))!;
    expect(t.samples).toHaveLength(24);
    const pts = t.samples.map((s) => s.pts);
    expect(pts).not.toEqual([...pts].sort((a, b) => a - b)); // reordered
    const sorted = [...pts].sort((a, b) => a - b);
    expect(sorted[0]).toBe(0); // edit list removes the B-frame delay
    sorted.forEach((p, i) => expect(p).toBeCloseTo((i * 1e6) / 24, -2));
    expect(t.samples.filter((s) => s.key).length).toBeGreaterThanOrEqual(2);
  });

  it('WebM: VP8 blocks with timestamps', async () => {
    const t = (await open('e2e/fixtures/clip.webm'))!;
    expect(t.codec).toBe('vp8');
    expect([t.width, t.height]).toEqual([320, 180]);
    expect(t.samples).toHaveLength(48);
    expect(t.samples[0].key).toBe(true);
    expect(t.samples[1].pts).toBeCloseTo(1e6 / 24, -3);
    const data = readFileSync('e2e/fixtures/clip.webm');
    // a VP8 keyframe starts with the start code 9d 01 2a at byte 3
    const s0 = t.samples[0];
    expect([...data.subarray(s0.offset + 3, s0.offset + 6)]).toEqual([0x9d, 0x01, 0x2a]);
  });

  it('Matroska and other WebM files', async () => {
    expect((await open('tests/fixtures/fps15.mkv'))!.samples).toHaveLength(12);
    expect((await open('tests/fixtures/fps25.webm'))!.samples).toHaveLength(15);
  });

  it('returns null for non-video files', async () => {
    expect(await open('e2e/fixtures/alpha.png')).toBeNull();
  });
});
