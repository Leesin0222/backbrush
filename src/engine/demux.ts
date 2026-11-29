/**
 * Minimal video demuxers (MP4/MOV and WebM/Matroska): enough to hand a video track's
 * encoded frames to WebCodecs' VideoDecoder. Audio is decoded elsewhere.
 */
import type { ByteSource } from './container';

export interface VideoSample {
  /** Byte offset and size of the encoded frame in the file. */
  offset: number;
  size: number;
  /** Presentation time, microseconds. */
  pts: number;
  /** Duration, microseconds (0 when unknown). */
  duration: number;
  key: boolean;
}

export interface VideoTrack {
  /** WebCodecs codec string, e.g. "avc1.64001f", "vp8", "vp09.00.10.08". */
  codec: string;
  /** Codec configuration record (avcC / hvcC / av1C) when the codec needs one. */
  description?: Uint8Array;
  width: number;
  height: number;
  /** In decode order. */
  samples: VideoSample[];
}

const u16 = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];
const u32 = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const i32 = (b: Uint8Array, o: number) => (b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3];
const fourcc = (b: Uint8Array, o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
const hex2 = (n: number) => n.toString(16).padStart(2, '0');

export async function demuxVideo(src: ByteSource): Promise<VideoTrack | null> {
  const head = await src.read(0, Math.min(src.size, 64));
  try {
    if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return await demuxWebm(src);
    if (head.length >= 8 && fourcc(head, 4) === 'ftyp') return await demuxMp4(src);
  } catch {
    /* unsupported layout */
  }
  return null;
}

// ───────────────────────── MP4 ─────────────────────────

interface Box {
  type: string;
  body: number;
  end: number;
}

function* boxes(b: Uint8Array, start: number, end: number): Generator<Box> {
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

const child = (b: Uint8Array, parent: Box, type: string) => {
  for (const c of boxes(b, parent.body, parent.end)) if (c.type === type) return c;
  return null;
};

async function readMoov(src: ByteSource): Promise<Uint8Array | null> {
  let o = 0;
  while (o + 8 <= src.size) {
    const h = await src.read(o, o + 16);
    let size = u32(h, 0);
    if (size === 1) size = u32(h, 8) * 2 ** 32 + u32(h, 12);
    else if (size === 0) size = src.size - o;
    if (size < 8) return null;
    if (fourcc(h, 4) === 'moov') return src.read(o, o + size);
    o += size;
  }
  return null;
}

/** Codec string from an avcC record: avc1.PPCCLL */
function avcCodec(avcC: Uint8Array): string {
  return `avc1.${hex2(avcC[1])}${hex2(avcC[2])}${hex2(avcC[3])}`;
}

/** Codec string from an hvcC record (ISO/IEC 14496-15 Annex E). */
function hevcCodec(type: string, c: Uint8Array): string {
  const space = c[1] >> 6;
  const tier = (c[1] >> 5) & 1;
  const profile = c[1] & 0x1f;
  let compat = u32(c, 2);
  let rev = 0;
  for (let i = 0; i < 32; i++) {
    rev = (rev << 1) | (compat & 1);
    compat >>>= 1;
  }
  const level = c[12];
  const constraints: string[] = [];
  for (let i = 6; i < 12; i++) constraints.push(c[i].toString(16).toUpperCase());
  while (constraints.length && constraints[constraints.length - 1] === '0') constraints.pop();
  const parts = [`${['', 'A', 'B', 'C'][space]}${profile}`, (rev >>> 0).toString(16).toUpperCase(), `${tier ? 'H' : 'L'}${level}`, ...constraints];
  return `${type}.${parts.join('.')}`;
}

/** Codec string from a vpcC box body (after version/flags). */
function vp9Codec(v: Uint8Array): string {
  const profile = v[0];
  const level = v[1];
  const depth = v[2] >> 4;
  return `vp09.${String(profile).padStart(2, '0')}.${String(level).padStart(2, '0')}.${String(depth).padStart(2, '0')}`;
}

/** Codec string from an av1C record. */
function av1Codec(c: Uint8Array): string {
  const profile = c[1] >> 5;
  const level = c[1] & 0x1f;
  const tier = c[2] >> 7;
  const highBit = (c[2] >> 6) & 1;
  const twelve = (c[2] >> 5) & 1;
  const depth = profile === 2 && highBit ? (twelve ? 12 : 10) : highBit ? 10 : 8;
  return `av01.${profile}.${String(level).padStart(2, '0')}${tier ? 'H' : 'M'}.${String(depth).padStart(2, '0')}`;
}

async function demuxMp4(src: ByteSource): Promise<VideoTrack | null> {
  const moov = await readMoov(src);
  if (!moov) return null;
  for (const trak of boxes(moov, 8, moov.length)) {
    if (trak.type !== 'trak') continue;
    const mdia = child(moov, trak, 'mdia');
    if (!mdia) continue;
    const hdlr = child(moov, mdia, 'hdlr');
    if (!hdlr || fourcc(moov, hdlr.body + 8) !== 'vide') continue;
    const mdhd = child(moov, mdia, 'mdhd')!;
    const timescale = u32(moov, mdhd.body + (moov[mdhd.body] === 1 ? 20 : 12));
    const minf = child(moov, mdia, 'minf');
    const stbl = minf && child(moov, minf, 'stbl');
    if (!stbl || !timescale) return null;

    // sample description: codec + config
    const stsd = child(moov, stbl, 'stsd')!;
    const entry = boxes(moov, stsd.body + 8, stsd.end).next().value as Box | undefined;
    if (!entry) return null;
    const width = u16(moov, entry.body + 24);
    const height = u16(moov, entry.body + 26);
    let codec = '';
    let description: Uint8Array | undefined;
    for (const c of boxes(moov, entry.body + 78, entry.end)) {
      const body = moov.slice(c.body, c.end);
      if (c.type === 'avcC') (codec = avcCodec(body)), (description = body);
      else if (c.type === 'hvcC') (codec = hevcCodec(entry.type, body)), (description = body);
      else if (c.type === 'vpcC') codec = vp9Codec(body.subarray(4));
      else if (c.type === 'av1C') (codec = av1Codec(body)), (description = body);
    }
    if (!codec) return null;

    // sample tables
    const sizes: number[] = [];
    const stsz = child(moov, stbl, 'stsz') ?? child(moov, stbl, 'stz2');
    if (!stsz || stsz.type !== 'stsz') return null;
    const fixed = u32(moov, stsz.body + 4);
    const count = u32(moov, stsz.body + 8);
    for (let i = 0; i < count; i++) sizes.push(fixed || u32(moov, stsz.body + 12 + i * 4));

    const chunkOffsets: number[] = [];
    const stco = child(moov, stbl, 'stco');
    const co64 = child(moov, stbl, 'co64');
    if (stco) for (let i = 0, n = u32(moov, stco.body + 4); i < n; i++) chunkOffsets.push(u32(moov, stco.body + 8 + i * 4));
    else if (co64) for (let i = 0, n = u32(moov, co64.body + 4); i < n; i++) chunkOffsets.push(u32(moov, co64.body + 8 + i * 8) * 2 ** 32 + u32(moov, co64.body + 12 + i * 8));
    else return null;

    const stsc = child(moov, stbl, 'stsc')!;
    const runs: { first: number; per: number }[] = [];
    for (let i = 0, n = u32(moov, stsc.body + 4); i < n; i++) runs.push({ first: u32(moov, stsc.body + 8 + i * 12) - 1, per: u32(moov, stsc.body + 12 + i * 12) });
    const offsets: number[] = [];
    for (let r = 0; r < runs.length && offsets.length < count; r++) {
      const lastChunk = r + 1 < runs.length ? runs[r + 1].first : chunkOffsets.length;
      for (let ch = runs[r].first; ch < lastChunk && offsets.length < count; ch++) {
        let o = chunkOffsets[ch];
        for (let k = 0; k < runs[r].per && offsets.length < count; k++) {
          offsets.push(o);
          o += sizes[offsets.length - 1];
        }
      }
    }

    const durations: number[] = [];
    const stts = child(moov, stbl, 'stts')!;
    for (let i = 0, n = u32(moov, stts.body + 4); i < n; i++) {
      const c = u32(moov, stts.body + 8 + i * 8);
      const d = u32(moov, stts.body + 12 + i * 8);
      for (let k = 0; k < c; k++) durations.push(d);
    }
    const ctso: number[] = [];
    const ctts = child(moov, stbl, 'ctts');
    if (ctts) {
      const v1 = moov[ctts.body] === 1;
      for (let i = 0, n = u32(moov, ctts.body + 4); i < n; i++) {
        const c = u32(moov, ctts.body + 8 + i * 8);
        const off = v1 ? i32(moov, ctts.body + 12 + i * 8) : u32(moov, ctts.body + 12 + i * 8);
        for (let k = 0; k < c; k++) ctso.push(off);
      }
    }
    const stss = child(moov, stbl, 'stss');
    const sync = stss ? new Set(Array.from({ length: u32(moov, stss.body + 4) }, (_, i) => u32(moov, stss.body + 8 + i * 4) - 1)) : null;

    // edit list: skip leading media time (e.g. the B-frame delay ffmpeg inserts)
    let startOffset = 0;
    const edts = child(moov, trak, 'edts');
    const elst = edts && child(moov, edts, 'elst');
    if (elst && u32(moov, elst.body + 4) > 0) {
      const v1 = moov[elst.body] === 1;
      const mediaTime = v1 ? i32(moov, elst.body + 16) * 2 ** 32 + u32(moov, elst.body + 20) : i32(moov, elst.body + 12);
      if (mediaTime > 0) startOffset = mediaTime;
    }

    const samples: VideoSample[] = [];
    let dts = 0;
    for (let i = 0; i < count; i++) {
      const pts = dts + (ctso[i] ?? 0) - startOffset;
      samples.push({
        offset: offsets[i],
        size: sizes[i],
        pts: Math.round((pts / timescale) * 1e6),
        duration: Math.round(((durations[i] ?? 0) / timescale) * 1e6),
        key: sync ? sync.has(i) : true,
      });
      dts += durations[i] ?? 0;
    }
    return { codec, description, width, height, samples };
  }
  return null;
}

// ───────────────────────── WebM / Matroska ─────────────────────────

function vint(b: Uint8Array, o: number, keepMarker: boolean): { value: number; len: number } | null {
  const first = b[o];
  if (first === undefined || first === 0) return null;
  let len = 1;
  while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++;
  if (len > 8 || o + len > b.length) return null;
  let value = keepMarker ? first : first & (0xff >> len);
  for (let i = 1; i < len; i++) value = value * 256 + b[o + i];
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
    // unknown-size element (live WebM): it runs to the end of its parent; the caller
    // walks into it, so stop here rather than reading its children twice
    if (size.value === Infinity) return;
    o = stop;
  }
}

const uint = (b: Uint8Array, s: number, e: number) => {
  let v = 0;
  for (let i = s; i < e; i++) v = v * 256 + b[i];
  return v;
};

const MAX_WEBM_BYTES = 1024 * 1024 * 1024;

async function demuxWebm(src: ByteSource): Promise<VideoTrack | null> {
  if (src.size > MAX_WEBM_BYTES) return null;
  const b = await src.read(0, src.size);
  let scale = 1_000_000;
  let track = -1;
  let codecId = '';
  let priv: Uint8Array | undefined;
  let width = 0;
  let height = 0;
  const samples: VideoSample[] = [];
  let clusterTime = 0;

  const walk = (start: number, end: number) => {
    for (const el of elements(b, start, end)) {
      switch (el.id) {
        case 0x18538067: // Segment
        case 0x1f43b675: // Cluster
          walk(el.body, el.end);
          break;
        case 0x1549a966: // Info
          for (const c of elements(b, el.body, el.end)) if (c.id === 0x2ad7b1) scale = uint(b, c.body, c.end);
          break;
        case 0x1654ae6b: // Tracks
          for (const t of elements(b, el.body, el.end)) {
            if (t.id !== 0xae) continue;
            let type = 0, num = 0, id = '', cp: Uint8Array | undefined, w = 0, hgt = 0;
            for (const c of elements(b, t.body, t.end)) {
              if (c.id === 0x83) type = uint(b, c.body, c.end);
              else if (c.id === 0xd7) num = uint(b, c.body, c.end);
              else if (c.id === 0x86) id = new TextDecoder().decode(b.subarray(c.body, c.end));
              else if (c.id === 0x63a2) cp = b.slice(c.body, c.end);
              else if (c.id === 0xe0)
                for (const v of elements(b, c.body, c.end)) {
                  if (v.id === 0xb0) w = uint(b, v.body, v.end);
                  else if (v.id === 0xba) hgt = uint(b, v.body, v.end);
                }
            }
            if (type === 1 && track < 0) [track, codecId, priv, width, height] = [num, id, cp, w, hgt];
          }
          break;
        case 0xe7: // Cluster Timecode
          clusterTime = uint(b, el.body, el.end);
          break;
        case 0xa3: // SimpleBlock
          block(el.body, el.end, null);
          break;
        case 0xa0: {
          // BlockGroup: keyframe unless it references another block
          let blk: { body: number; end: number } | null = null;
          let ref = false;
          for (const c of elements(b, el.body, el.end)) {
            if (c.id === 0xa1) blk = c;
            else if (c.id === 0xfb) ref = true;
          }
          if (blk) block(blk.body, blk.end, !ref);
          break;
        }
      }
    }
  };

  const block = (body: number, end: number, key: boolean | null) => {
    const tn = vint(b, body, false);
    if (!tn || tn.value !== track) return;
    const p = body + tn.len;
    const rel = (b[p] << 8) | b[p + 1];
    const flags = b[p + 2];
    if (flags & 0x06) throw new Error('laced video blocks are not supported');
    const time = clusterTime + (rel > 0x7fff ? rel - 0x10000 : rel);
    samples.push({ offset: p + 3, size: end - (p + 3), pts: Math.round((time * scale) / 1000), duration: 0, key: key ?? (flags & 0x80) !== 0 });
  };

  walk(0, b.length);
  if (track < 0 || !samples.length) return null;
  let codec = '';
  let description: Uint8Array | undefined;
  if (codecId === 'V_VP8') codec = 'vp8';
  else if (codecId === 'V_VP9') codec = 'vp09.00.10.08';
  else if (codecId === 'V_AV1' && priv) (codec = av1Codec(priv)), (description = priv);
  else if (codecId === 'V_MPEG4/ISO/AVC' && priv) (codec = avcCodec(priv)), (description = priv);
  else return null;
  // durations from the next frame in presentation order
  const order = samples.map((_, i) => i).sort((x, y) => samples[x].pts - samples[y].pts);
  for (let k = 0; k + 1 < order.length; k++) samples[order[k]].duration = samples[order[k + 1]].pts - samples[order[k]].pts;
  return { codec, description, width, height, samples };
}
