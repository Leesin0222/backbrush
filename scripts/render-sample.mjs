#!/usr/bin/env node
/**
 * Renders the built-in sample image: a surreal sculpture garden at sunset.
 * Pure-JS ray marcher (soft shadows, AO, reflections, volumetric-ish fog, ACES),
 * split across worker threads. Writes a PNG; convert it to JPEG for the app:
 *
 *   node scripts/render-sample.mjs out.png [width] [height] [samples]
 *   ffmpeg -y -i out.png -q:v 2 src/assets/sample.jpg
 *
 * The scene is generated from scratch, so the image carries no third-party rights.
 */
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

// ───────────────────────── math helpers ─────────────────────────
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const mix = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, v) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const norm = (x, y, z) => {
  const l = Math.sqrt(x * x + y * y + z * z) || 1;
  return [x / l, y / l, z / l];
};

function hash3(x, y, z) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(z | 0, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function noise3(x, y, z) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy), uz = fz * fz * (3 - 2 * fz);
  const n = (a, b, c) => hash3(ix + a, iy + b, iz + c);
  return mix(
    mix(mix(n(0, 0, 0), n(1, 0, 0), ux), mix(n(0, 1, 0), n(1, 1, 0), ux), uy),
    mix(mix(n(0, 0, 1), n(1, 0, 1), ux), mix(n(0, 1, 1), n(1, 1, 1), ux), uy),
    uz,
  );
}

function fbm(x, y, z, oct = 5) {
  let s = 0, a = 0.5, f = 1;
  for (let i = 0; i < oct; i++) {
    s += a * noise3(x * f, y * f, z * f);
    f *= 2.03;
    a *= 0.5;
  }
  return s;
}

// ───────────────────────── scene ─────────────────────────
const SUN = norm(0.135, 0.085, -1); // low sun, framed by the ring
const SUN_COL = [1.0, 0.68, 0.42];
const TORUS = { x: 1.4, y: 1.9, z: -1.2, R: 1.6, r: 0.3, rot: -0.28 };
const TC = Math.cos(TORUS.rot), TS = Math.sin(TORUS.rot);

function sdBox(x, y, z, bx, by, bz) {
  const qx = Math.abs(x) - bx, qy = Math.abs(y) - by, qz = Math.abs(z) - bz;
  const mx = Math.max(qx, 0), my = Math.max(qy, 0), mz = Math.max(qz, 0);
  return Math.sqrt(mx * mx + my * my + mz * mz) + Math.min(Math.max(qx, Math.max(qy, qz)), 0);
}

function sdCyl(x, y, z, r, hh) {
  const dx = Math.sqrt(x * x + z * z) - r, dy = Math.abs(y) - hh;
  const mx = Math.max(dx, 0), my = Math.max(dy, 0);
  return Math.min(Math.max(dx, dy), 0) + Math.sqrt(mx * mx + my * my);
}

function column(x, y, z, height) {
  let d = sdBox(x, y - 0.15, z, 0.55, 0.15, 0.55);
  d = Math.min(d, sdBox(x, y - 0.36, z, 0.46, 0.06, 0.46));
  const a = Math.atan2(z, x);
  const r = 0.34 + 0.018 * Math.cos(a * 20);
  const shaftH = height - 0.42;
  d = Math.min(d, sdCyl(x, y - 0.42 - shaftH / 2, z, r, shaftH / 2) * 0.8);
  return d;
}

let MAT = 0;
function map(x, y, z) {
  let d = y;
  MAT = 1; // floor

  // plinth + chrome sphere
  let t = sdCyl(x + 1.7, y - 0.08, z - 0.3, 1.15, 0.08);
  if (t < d) (d = t), (MAT = 8);
  t = Math.sqrt((x + 1.7) ** 2 + (y - 1.16) ** 2 + (z - 0.3) ** 2) - 1.0;
  if (t < d) (d = t), (MAT = 2);

  // upright ring
  {
    const px = x - TORUS.x, py = y - TORUS.y, pz = z - TORUS.z;
    const lx = TC * px - TS * pz, lz = TS * px + TC * pz;
    const qx = Math.sqrt(lx * lx + py * py) - TORUS.R;
    t = Math.sqrt(qx * qx + lz * lz) - TORUS.r;
    if (t < d) (d = t), (MAT = 3);
  }

  // columns: one whole, one broken
  t = column(x - 3.5, y, z + 3.6, 3.4);
  t = Math.min(t, sdBox(x - 3.5, y - 3.52, z + 3.6, 0.6, 0.12, 0.6));
  if (t < d) (d = t), (MAT = 4);
  t = Math.max(column(x + 3.9, y, z + 3.0, 2.2), y - 1.55 - 0.18 * Math.sin(x * 9 + z * 5));
  if (t < d) (d = t), (MAT = 4);

  // foreground spheres
  t = Math.sqrt((x - 0.35) ** 2 + (y - 0.42) ** 2 + (z - 1.7) ** 2) - 0.42;
  if (t < d) (d = t), (MAT = 5);
  t = Math.sqrt((x - 1.1) ** 2 + (y - 0.22) ** 2 + (z - 2.4) ** 2) - 0.22;
  if (t < d) (d = t), (MAT = 6);

  // distant monoliths in the haze
  t = Math.min(sdBox(x + 17, y - 9, z + 50, 1.1, 9, 0.6), sdBox(x - 24, y - 12, z + 66, 1.4, 12, 0.8));
  if (t < d) (d = t), (MAT = 7);
  return d;
}

function normalAt(x, y, z) {
  const e = 0.0007;
  const m = MAT;
  const n = norm(
    map(x + e, y, z) - map(x - e, y, z),
    map(x, y + e, z) - map(x, y - e, z),
    map(x, y, z + e) - map(x, y, z - e),
  );
  MAT = m;
  return n;
}

function march(ox, oy, oz, dx, dy, dz, maxT = 160) {
  let t = 0.002;
  for (let i = 0; i < 260; i++) {
    const h = map(ox + dx * t, oy + dy * t, oz + dz * t);
    if (h < 0.0004 * t) return t;
    t += h;
    if (t > maxT) break;
  }
  return -1;
}

function softShadow(ox, oy, oz, dx, dy, dz, k) {
  let res = 1, t = 0.02;
  for (let i = 0; i < 90 && t < 40; i++) {
    const h = map(ox + dx * t, oy + dy * t, oz + dz * t);
    if (h < 0.0004) return 0;
    res = Math.min(res, (k * h) / t);
    t += clamp(h, 0.01, 0.6);
  }
  return clamp(res, 0, 1);
}

function ambientOcclusion(x, y, z, nx, ny, nz) {
  let occ = 0, w = 1;
  for (let i = 1; i <= 5; i++) {
    const h = 0.03 + 0.11 * i;
    occ += (h - map(x + nx * h, y + ny * h, z + nz * h)) * w;
    w *= 0.75;
  }
  return clamp(1 - 1.6 * occ, 0, 1);
}

function sky(dx, dy, dz, withSun = true) {
  const y = Math.max(dy, 0);
  const h = smooth(0, 0.1, y), z = smooth(0.05, 0.3, y);
  let r = mix(mix(1.5, 0.34, h), 0.012, z);
  let g = mix(mix(0.5, 0.08, h), 0.014, z);
  let b = mix(mix(0.16, 0.26, h), 0.07, z);

  // stratus clouds lit from the low sun
  if (dy > 0.005) {
    const inv = 1 / (dy + 0.06);
    const u = dx * inv, v = dz * inv;
    const n = fbm(u * 0.55 + 3.1, v * 2.4, 0.5, 6);
    const dens = smooth(0.47, 0.78, n) * smooth(0.0, 0.05, dy) * (1 - smooth(0.32, 0.75, dy));
    const s = Math.max(0, dx * SUN[0] + dy * SUN[1] + dz * SUN[2]);
    const lit = Math.pow(s, 14) * 1.1 + 0.05 * (1 - y);
    const cr = mix(0.05, 1.9, lit), cg = mix(0.025, 0.6, lit), cb = mix(0.08, 0.3, lit);
    const a = dens * 0.88;
    r = mix(r, cr, a);
    g = mix(g, cg, a);
    b = mix(b, cb, a);
  }
  // a few early stars in the dark upper sky
  if (dy > 0.14) {
    const gx = Math.floor((dx / dy) * 220), gz = Math.floor((dz / dy) * 220);
    const st = hash3(gx, gz, 7);
    if (st > 0.9965) {
      const k = (st - 0.9965) / 0.0035 * smooth(0.14, 0.3, dy) * 0.9;
      r += k;
      g += k * 0.9;
      b += k * 1.1;
    }
  }
  if (dy < 0) {
    const k = smooth(0, -0.3, dy);
    r = mix(r, 0.35, k);
    g = mix(g, 0.22, k);
    b = mix(b, 0.24, k);
  }

  const s = Math.max(0, dx * SUN[0] + dy * SUN[1] + dz * SUN[2]);
  const glow = Math.pow(s, 48) * 0.6 + Math.pow(s, 260) * 2.4;
  r += SUN_COL[0] * glow;
  g += SUN_COL[1] * glow;
  b += SUN_COL[2] * glow;
  if (withSun && s > 0.99962) {
    const e = smooth(0.99962, 0.9998, s);
    r += 9 * e;
    g += 7 * e;
    b += 4.5 * e;
  }
  return [r, g, b];
}

function fog(col, t, dx, dy, dz) {
  const f = (1 - Math.exp(-t * 0.011)) * 0.85;
  const s = Math.max(0, dx * SUN[0] + dy * SUN[1] + dz * SUN[2]);
  const w = Math.pow(s, 5);
  const fr = mix(0.3, 1.5, w), fg = mix(0.09, 0.55, w), fb = mix(0.14, 0.2, w);
  return [mix(col[0], fr, f), mix(col[1], fg, f), mix(col[2], fb, f)];
}

function material(m, x, y, z) {
  switch (m) {
    case 1: {
      // checker floor with grout
      const fx = x - Math.floor(x), fz = z - Math.floor(z);
      const odd = (Math.floor(x) + Math.floor(z)) & 1;
      const grout = Math.min(Math.min(fx, 1 - fx), Math.min(fz, 1 - fz)) < 0.012;
      const n = fbm(x * 3, 0, z * 3, 3) * 0.12;
      if (grout) return { alb: [0.1, 0.09, 0.09], refl: 0.02, spec: 0.1, shin: 20 };
      return odd
        ? { alb: [0.7 - n, 0.64 - n, 0.56 - n], refl: 0.2, spec: 0.5, shin: 90 }
        : { alb: [0.012 + n * 0.1, 0.03 + n * 0.15, 0.04 + n * 0.15], refl: 0.75, spec: 0.8, shin: 120 };
    }
    case 2:
      return { alb: [0.92, 0.86, 0.8], refl: 1, spec: 1.5, shin: 300, mirror: true };
    case 3: {
      const n = fbm(x * 4, y * 4, z * 4, 4);
      return { alb: [0.72 * (0.8 + n * 0.4), 0.26 * (0.8 + n * 0.4), 0.2 * (0.8 + n * 0.4)], refl: 0, spec: 0.2, shin: 16 };
    }
    case 4:
    case 5: {
      const v = Math.abs(Math.sin(x * 2.2 + y * 3.1 + fbm(x * 1.6, y * 1.6, z * 1.6, 5) * 7));
      const vein = smooth(0.0, 0.12, v);
      const base = m === 5 ? [0.93, 0.91, 0.88] : [0.85, 0.82, 0.78];
      return { alb: base.map((c) => mix(c * 0.45, c, vein)), refl: m === 5 ? 0.06 : 0, spec: 0.35, shin: 60 };
    }
    case 6:
      return { alb: [0.015, 0.015, 0.02], refl: 0.9, spec: 2.5, shin: 400, gloss: true };
    case 7:
      return { alb: [0.12, 0.1, 0.13], refl: 0, spec: 0, shin: 1 };
    case 8:
      return { alb: [0.09, 0.08, 0.09], refl: 0.1, spec: 0.4, shin: 40 };
  }
  return { alb: [1, 0, 1], refl: 0, spec: 0, shin: 1 };
}

function trace(ox, oy, oz, dx, dy, dz, depth) {
  const t = march(ox, oy, oz, dx, dy, dz);
  if (t < 0) return sky(dx, dy, dz, true);
  const px = ox + dx * t, py = oy + dy * t, pz = oz + dz * t;
  const m = MAT;
  const [nx, ny, nz] = normalAt(px, py, pz);
  const mat = material(m, px, py, pz);

  const ndl = Math.max(0, nx * SUN[0] + ny * SUN[1] + nz * SUN[2]);
  const sh = ndl > 0 ? softShadow(px + nx * 0.003, py + ny * 0.003, pz + nz * 0.003, SUN[0], SUN[1], SUN[2], 14) : 0;
  const ao = depth === 0 ? ambientOcclusion(px, py, pz, nx, ny, nz) : 0.8;

  // hemispheric sky light: violet from above, warm bounce from below
  const up = ny * 0.5 + 0.5;
  const ar = mix(0.2, 0.12, up), ag = mix(0.07, 0.07, up), ab = mix(0.05, 0.24, up);
  // warm rim on silhouettes when looking toward the sun
  const back = Math.pow(clamp(1 - Math.abs(nx * dx + ny * dy + nz * dz), 0, 1), 3) * Math.max(0, dx * SUN[0] + dz * SUN[2]);

  let r = 0, g = 0, b = 0;
  if (!mat.mirror) {
    const L = 3.1 * ndl * sh;
    r = mat.alb[0] * (SUN_COL[0] * L + ar * ao * 0.8);
    g = mat.alb[1] * (SUN_COL[1] * L + ag * ao * 0.8);
    b = mat.alb[2] * (SUN_COL[2] * L + ab * ao * 0.8);
  }
  const [hx, hy, hz] = norm(SUN[0] - dx, SUN[1] - dy, SUN[2] - dz);
  const spec = Math.pow(Math.max(0, nx * hx + ny * hy + nz * hz), mat.shin) * mat.spec * sh * 3;
  r += SUN_COL[0] * (spec + back * 0.35);
  g += SUN_COL[1] * (spec + back * 0.35);
  b += SUN_COL[2] * (spec + back * 0.35);

  if (mat.refl > 0) {
    const dn = dx * nx + dy * ny + dz * nz;
    const rx = dx - 2 * dn * nx, ry = dy - 2 * dn * ny, rz = dz - 2 * dn * nz;
    const fres = Math.pow(1 - Math.max(0, -dn), 5);
    let rc;
    if (depth < 2) rc = trace(px + nx * 0.004, py + ny * 0.004, pz + nz * 0.004, rx, ry, rz, depth + 1);
    else rc = sky(rx, ry, rz, false);
    let k;
    if (mat.mirror) k = 0.78 + 0.22 * fres;
    else if (mat.gloss) k = 0.04 + 0.96 * fres;
    else k = (0.03 + 0.97 * fres) * mat.refl;
    const tint = mat.mirror ? mat.alb : [1, 1, 1];
    r += rc[0] * k * tint[0] * (mat.mirror ? 1 : ao);
    g += rc[1] * k * tint[1] * (mat.mirror ? 1 : ao);
    b += rc[2] * k * tint[2] * (mat.mirror ? 1 : ao);
  }
  return fog([r, g, b], t, dx, dy, dz);
}

// ───────────────────────── camera & tone ─────────────────────────
const CAM = { x: 0.25, y: 1.5, z: 7.0, tx: 0.45, ty: 1.3, tz: 0, fov: 40 };

function aces(x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0, 1);
}

const toSrgb = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
/** Gentle S-curve in display space: deeper blacks, punchier mids. */
const grade = (c) => clamp(mix(c, c * c * (3 - 2 * c), 0.45) * 1.02 - 0.01, 0, 1);

function renderRows(W, H, SS, y0, y1) {
  const [fx, fy, fz] = norm(CAM.tx - CAM.x, CAM.ty - CAM.y, CAM.tz - CAM.z);
  const [rx, ry, rz] = norm(-fz, 0, fx); // right = forward × world up
  const ux = ry * fz - rz * fy, uy = rz * fx - rx * fz, uz = rx * fy - ry * fx;
  const th = Math.tan((CAM.fov * Math.PI) / 360);
  const out = new Uint8Array((y1 - y0) * W * 3);
  for (let y = y0; y < y1; y++) {
    for (let x = 0; x < W; x++) {
      let r = 0, g = 0, b = 0;
      for (let sy = 0; sy < SS; sy++)
        for (let sx = 0; sx < SS; sx++) {
          const u = ((x + (sx + 0.5) / SS) / W) * 2 - 1;
          const v = 1 - ((y + (sy + 0.5) / SS) / H) * 2;
          const px = u * th * (W / H), py = v * th;
          const [dx, dy, dz] = norm(fx + rx * px + ux * py, fy + ry * px + uy * py, fz + rz * px + uz * py);
          const c = trace(CAM.x, CAM.y, CAM.z, dx, dy, dz, 0);
          r += c[0];
          g += c[1];
          b += c[2];
        }
      const n = SS * SS;
      const nu = x / W - 0.5, nv = y / H - 0.5;
      const vig = 1 - 0.55 * (nu * nu + nv * nv) * 2;
      const exp = 0.8 * vig;
      const i = ((y - y0) * W + x) * 3;
      out[i] = Math.round(grade(toSrgb(aces((r / n) * exp))) * 255);
      out[i + 1] = Math.round(grade(toSrgb(aces((g / n) * exp))) * 255);
      out[i + 2] = Math.round(grade(toSrgb(aces((b / n) * exp))) * 255);
    }
  }
  return out;
}

// ───────────────────────── PNG + threading ─────────────────────────
function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function png(W, H, rgb) {
  const raw = Buffer.alloc((W * 3 + 1) * H);
  for (let y = 0; y < H; y++) {
    raw[y * (W * 3 + 1)] = 0;
    rgb.copy ? rgb.copy(raw, y * (W * 3 + 1) + 1, y * W * 3, (y + 1) * W * 3) : raw.set(rgb.subarray(y * W * 3, (y + 1) * W * 3), y * (W * 3 + 1) + 1);
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

if (isMainThread) {
  const out = process.argv[2] ?? 'sample.png';
  const W = +(process.argv[3] ?? 1440);
  const H = +(process.argv[4] ?? 900);
  const SS = +(process.argv[5] ?? 2);
  const threads = Math.max(1, availableParallelism() - 1);
  const band = 8;
  const rgb = new Uint8Array(W * H * 3);
  let next = 0;
  let done = 0;
  const t0 = Date.now();
  const self = fileURLToPath(import.meta.url);
  await new Promise((resolve) => {
    for (let k = 0; k < threads; k++) {
      const w = new Worker(self, { workerData: { W, H, SS } });
      const feed = () => {
        if (next >= H) return w.terminate();
        const y0 = next;
        next = Math.min(H, next + band);
        w.postMessage({ y0, y1: next });
      };
      w.on('message', ({ y0, data }) => {
        rgb.set(data, y0 * W * 3);
        done += data.length / (W * 3);
        process.stdout.write(`\r${((done / H) * 100).toFixed(0)}%`);
        if (done >= H) resolve();
        feed();
      });
      feed();
    }
  });
  writeFileSync(out, png(W, H, rgb));
  console.log(`\n${out} ${W}×${H} ×${SS * SS}spp in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
} else {
  const { W, H, SS } = workerData;
  parentPort.on('message', ({ y0, y1 }) => {
    const data = renderRows(W, H, SS, y0, y1);
    parentPort.postMessage({ y0, data }, [data.buffer]);
  });
}
