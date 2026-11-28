/**
 * Reads a video's frame rate straight from its container header, so it doesn't
 * depend on how fast the browser can decode or paint (playback-based estimates
 * halve on slow machines). Supports MP4/MOV (ISO BMFF) and WebM/Matroska.
 * Works on a byte source so it runs on Blobs in the browser and Buffers in tests.
 */

export type ByteSource = { size: number; read(start: number, end: number): Promise<Uint8Array> };

export function blobSource(b: Blob): ByteSource {
  return { size: b.size, read: async (s, e) => new Uint8Array(await b.slice(s, e).arrayBuffer()) };
}

export function bytesSource(u: Uint8Array): ByteSource {
  return { size: u.length, read: async (s, e) => u.subarray(s, Math.min(e, u.length)) };
}

/** Frame rate from the container, or 0 when it can't be determined. */
export async function containerFps(src: ByteSource): Promise<number> {
  const head = await src.read(0, Math.min(src.size, 64));
  try {
    if (head.length >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return await webmFps(src);
    if (head.length >= 8 && String.fromCharCode(...head.subarray(4, 8)) === 'ftyp') return await mp4Fps(src);
  } catch {
    /* malformed or unusual file: let the caller fall back */
  }
  return 0;
}

// ───────────────────────── MP4 / MOV ─────────────────────────

const u32 = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const fourcc = (b: Uint8Array, o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

/** Iterates boxes inside `b[start..end)`. */
function* boxes(b: Uint8Array, start: number, end: number): Generator<{ type: string; body: number; end: number }> {
  let o = start;
  while (o + 8 <= end) {
    let size = u32(b, o);
    const type = fourcc(b, o + 4);
    let header = 8;
    if (size === 1) {
      size = u32(b, o + 8) * 2 ** 32 + u32(b, o + 12);
      header = 16;
    } else if (size === 0) size = end - o;
    if (size < header) return;
    yield { type, body: o + header, end: Math.min(end, o + size) };
    o += size;
  }
}

async function mp4Fps(src: ByteSource): Promise<number> {
  // find the top-level moov box without reading the whole file (it may sit at the end)
  let o = 0;
  let moov: Uint8Array | null = null;
  while (o + 8 <= src.size) {
    const h = await src.read(o, o + 16);
    let size = u32(h, 0);
    const type = fourcc(h, 4);
    if (size === 1) size = u32(h, 8) * 2 ** 32 + u32(h, 12);
    else if (size === 0) size = src.size - o;
    if (size < 8) return 0;
    if (type === 'moov') {
      moov = await src.read(o, o + size);
      break;
    }
    o += size;
  }
  if (!moov) return 0;
  for (const trak of boxes(moov, 8, moov.length)) {
    if (trak.type !== 'trak') continue;
    let timescale = 0;
    let delta = 0;
    let isVideo = false;
    const walk = (start: number, end: number) => {
      for (const bx of boxes(moov!, start, end)) {
        if (bx.type === 'mdia' || bx.type === 'minf' || bx.type === 'stbl') walk(bx.body, bx.end);
        else if (bx.type === 'hdlr') isVideo = fourcc(moov!, bx.body + 8) === 'vide';
        else if (bx.type === 'mdhd') {
          const version = moov![bx.body];
          timescale = u32(moov!, bx.body + (version === 1 ? 20 : 12));
        } else if (bx.type === 'stts') {
          // the most common sample delta is the nominal frame duration
          const count = u32(moov!, bx.body + 4);
          let best = 0;
          for (let i = 0, p = bx.body + 8; i < count && p + 8 <= bx.end; i++, p += 8) {
            const n = u32(moov!, p);
            if (n > best) {
              best = n;
              delta = u32(moov!, p + 4);
            }
          }
        }
      }
    };
    walk(trak.body, trak.end);
    if (isVideo && timescale && delta) return round(timescale / delta);
  }
  return 0;
}

// ───────────────────────── WebM / Matroska ─────────────────────────

const ID = {
  Segment: 0x18538067,
  Info: 0x1549a966,
  TimecodeScale: 0x2ad7b1,
  Tracks: 0x1654ae6b,
  TrackEntry: 0xae,
  TrackNumber: 0xd7,
  TrackType: 0x83,
  DefaultDuration: 0x23e383,
  Cluster: 0x1f43b675,
  Timecode: 0xe7,
  SimpleBlock: 0xa3,
  BlockGroup: 0xa0,
  Block: 0xa1,
};

/** EBML variable-length integer. `keepMarker` for element IDs. */
function vint(b: Uint8Array, o: number, keepMarker: boolean): { value: number; len: number } | null {
  const first = b[o];
  if (first === undefined || first === 0) return null;
  let len = 1;
  while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++;
  if (len > 8 || o + len > b.length) return null;
  let value = keepMarker ? first : first & (0xff >> len);
  for (let i = 1; i < len; i++) value = value * 256 + b[o + i];
  // all-ones size means "unknown size"
  if (!keepMarker && value === 2 ** (7 * len) - 1) value = Infinity;
  return { value, len };
}

function* elements(b: Uint8Array, start: number, end: number): Generator<{ id: number; body: number; end: number }> {
  let o = start;
  while (o < end) {
    const id = vint(b, o, true);
    if (!id) return;
    const size = vint(b, o + id.len, false);
    if (!size) return;
    const body = o + id.len + size.len;
    const stop = size.value === Infinity ? end : Math.min(end, body + size.value);
    yield { id: id.value, body, end: stop };
    if (size.value === Infinity) return;
    o = stop;
  }
}

const uint = (b: Uint8Array, s: number, e: number) => {
  let v = 0;
  for (let i = s; i < e; i++) v = v * 256 + b[i];
  return v;
};

async function webmFps(src: ByteSource): Promise<number> {
  const b = await src.read(0, Math.min(src.size, 2 * 1024 * 1024));
  let timecodeScale = 1_000_000;
  let videoTrack = -1;
  const blockTimes: number[] = [];
  for (const top of elements(b, 0, b.length)) {
    if (top.id !== ID.Segment) continue;
    for (const el of elements(b, top.body, top.end)) {
      if (el.id === ID.Info) {
        for (const c of elements(b, el.body, el.end)) if (c.id === ID.TimecodeScale) timecodeScale = uint(b, c.body, c.end);
      } else if (el.id === ID.Tracks) {
        for (const t of elements(b, el.body, el.end)) {
          if (t.id !== ID.TrackEntry) continue;
          let type = 0;
          let num = 0;
          let dur = 0;
          for (const c of elements(b, t.body, t.end)) {
            if (c.id === ID.TrackType) type = uint(b, c.body, c.end);
            else if (c.id === ID.TrackNumber) num = uint(b, c.body, c.end);
            else if (c.id === ID.DefaultDuration) dur = uint(b, c.body, c.end);
          }
          if (type === 1) {
            if (dur) return round(1e9 / dur);
            videoTrack = num;
          }
        }
      } else if (el.id === ID.Cluster && videoTrack > 0) {
        // no DefaultDuration: infer from consecutive video block timestamps
        let clusterTime = 0;
        for (const c of elements(b, el.body, el.end)) {
          if (c.id === ID.Timecode) clusterTime = uint(b, c.body, c.end);
          const blockAt = c.id === ID.SimpleBlock ? c.body : c.id === ID.BlockGroup ? findBlock(b, c.body, c.end) : -1;
          if (blockAt < 0) continue;
          const track = vint(b, blockAt, false);
          if (!track || track.value !== videoTrack) continue;
          const rel = (b[blockAt + track.len] << 8) | b[blockAt + track.len + 1];
          blockTimes.push(clusterTime + (rel > 0x7fff ? rel - 0x10000 : rel));
        }
        if (blockTimes.length >= 12) break;
      }
    }
  }
  if (blockTimes.length < 3) return 0;
  const sorted = [...new Set(blockTimes)].sort((x, y) => x - y);
  const gaps = sorted.slice(1).map((t, i) => t - sorted[i]).filter((g) => g > 0);
  if (!gaps.length) return 0;
  const avg = (sorted[sorted.length - 1] - sorted[0]) / (sorted.length - 1);
  return round(1e9 / (avg * timecodeScale));
}

function findBlock(b: Uint8Array, start: number, end: number): number {
  for (const c of elements(b, start, end)) if (c.id === ID.Block) return c.body;
  return -1;
}

/** Keeps NTSC rates like 29.97 exact-ish, otherwise rounds to 3 decimals. */
function round(fps: number): number {
  return Number.isFinite(fps) && fps > 0 && fps < 1000 ? Math.round(fps * 1000) / 1000 : 0;
}
