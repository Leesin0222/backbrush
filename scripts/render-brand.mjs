#!/usr/bin/env node
/**
 * Renders the brand images from the mascot art in src/brand/:
 *   docs/brand.png        brand board (poses, colours, wordmark, icon, Bayer in each preset)
 *   public/icons/*.png    app icons (any, maskable, Apple touch)
 *   public/favicon.png    64px favicon, public/favicon.ico (16, 32, 48)
 *
 *   node scripts/render-brand.mjs
 */
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

/** An .ico file holding PNG images (supported by every current browser). */
function ico(pngs) {
  const head = Buffer.alloc(6 + 16 * pngs.length);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(pngs.length, 4);
  let offset = head.length;
  pngs.forEach((png, i) => {
    const size = png.readUInt32BE(16); // IHDR width
    const e = 6 + 16 * i;
    head.writeUInt8(size >= 256 ? 0 : size, e);
    head.writeUInt8(size >= 256 ? 0 : size, e + 1);
    head.writeUInt16LE(1, e + 4); // colour planes
    head.writeUInt16LE(32, e + 6); // bits per pixel
    head.writeUInt32LE(png.length, e + 8);
    head.writeUInt32LE(offset, e + 12);
    offset += png.length;
  });
  return Buffer.concat([head, ...pngs]);
}

const PORT = 4182;
const server = spawn('npx', ['vite', '--port', String(PORT), '--strictPort'], { stdio: 'ignore' });
for (let i = 0; i < 100; i++) {
  const ok = await fetch(`http://localhost:${PORT}/src/brand/mascot.ts`).then((r) => r.ok, () => false);
  if (ok) break;
  await new Promise((r) => setTimeout(r, 200));
}

try {
  const browser = await chromium.launch({ channel: 'chrome' });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1200 } });
  // a bare page on the dev server's origin so engine modules can be imported directly
  await page.route('**/__brand.html', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body></body></html>' }));
  await page.goto(`http://localhost:${PORT}/__brand.html`);
  const png = await page.evaluate(async () => {
    const { mascotUrl, BRAND } = await import('/src/brand/mascot.ts');
    const { renderFrame } = await import('/src/engine/pipeline.ts');
    const { BUILTIN_PRESETS } = await import('/src/app/presets.ts');

    const W = 1600;
    const H = 1180;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const g = c.getContext('2d');
    const sans = '-apple-system, "Apple SD Gothic Neo", "Segoe UI", sans-serif';
    const mono = 'ui-monospace, "SF Mono", Menlo, monospace';

    const art = {};
    for (const pose of ['idle', 'happy', 'sleep', 'ball'])
      for (const sticker of [false, true]) {
        const img = new Image();
        img.src = mascotUrl(pose, sticker);
        await img.decode();
        art[pose + (sticker ? '-sticker' : '')] = img;
      }
    /** Draws a pose fitted into a box, smoothly scaled. */
    const place = (key, x, y, w, h) => {
      const img = art[key];
      const k = Math.min(w / img.width, h / img.height);
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, x + (w - img.width * k) / 2, y + (h - img.height * k) / 2, img.width * k, img.height * k);
    };

    /** Draws a pose at w×h over `bg`, dithers it and returns a canvas. */
    async function dithered(pose, w, h, settings, bg, crop) {
      const img = art[pose];
      const src = new OffscreenCanvas(w, h);
      const sg = src.getContext('2d');
      sg.fillStyle = bg;
      sg.fillRect(0, 0, w, h);
      // fit inside the frame with a margin
      const k = Math.min(w / img.width, h / img.height) * 0.86;
      sg.imageSmoothingQuality = 'high';
      sg.drawImage(img, (w - img.width * k) / 2, (h - img.height * k) / 2, img.width * k, img.height * k);
      const data = sg.getImageData(0, 0, w, h).data;
      const out = renderFrame({ width: w, height: h, data, settings, time: 0.4, frame: 5 });
      const oc = document.createElement('canvas');
      oc.width = out.width;
      oc.height = out.height;
      oc.getContext('2d').putImageData(new ImageData(out.data, out.width, out.height), 0, 0);
      return oc;
    }
    const blit = (src, x, y, w, h) => {
      g.imageSmoothingEnabled = false;
      g.drawImage(src, x, y, w, h);
    };
    const card = (x, y, w, h, fill) => {
      g.fillStyle = fill;
      g.beginPath();
      g.roundRect(x, y, w, h, 14);
      g.fill();
    };
    const label = (text, x, y, color = 'rgba(241,237,227,0.6)', font = `600 13px ${mono}`) => {
      g.fillStyle = color;
      g.font = font;
      g.fillText(text, x, y);
    };

    // 5×7 pixel wordmark
    const GLYPHS = {
      B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
      A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
      C: ['01111', '10000', '10000', '10000', '10000', '10000', '01111'],
      K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
      R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
      U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
      S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
      H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
    };
    const wordmark = (text, x, y, px, color) => {
      g.fillStyle = color;
      let cx = x;
      for (const ch of text) {
        GLYPHS[ch].forEach((row, r) => [...row].forEach((v, k) => v === '1' && g.fillRect(cx + k * px, y + r * px, px - 1, px - 1)));
        cx += 6 * px;
      }
      return cx - x - px;
    };

    g.fillStyle = BRAND.ink;
    g.fillRect(0, 0, W, H);

    // ── hero ──
    card(40, 40, 900, 600, BRAND.paper);
    place('idle', 40, 60, 900, 500);
    label('BAYER  ·  바이어', 72, 604, BRAND.ink, `700 18px ${mono}`);
    label('Backbrush의 고슴도치입니다. 고슴도치의 등은 솔이라서 이름이 Backbrush입니다.', 270, 604, 'rgba(14,14,16,0.7)', `500 16px ${sans}`);

    // ── wordmark & colours ──
    const right = 980;
    const ww = wordmark('BACKBRUSH', right, 70, 9, BRAND.paper);
    g.fillStyle = BRAND.pink;
    g.fillRect(right + ww + 14, 70 + 9 * 5, 9 * 2 - 1, 9 * 2 - 1);
    label('브라우저에서 쓰는 디더링 스튜디오', right, 160, 'rgba(241,237,227,0.8)', `500 20px ${sans}`);

    const chips = [
      ['Ink', BRAND.ink, '배경, 1비트의 검정'],
      ['Paper', BRAND.paper, '메인 컬러, 버튼과 선택 상태'],
      ['Riso Pink', BRAND.pink, '바이어, 키프레임과 강조'],
      ['Cream', BRAND.cream, '바이어의 얼굴과 배'],
    ];
    chips.forEach(([name, hex, role], i) => {
      const y = 210 + i * 104;
      card(right, y, 96, 84, hex);
      if (hex === BRAND.ink) {
        g.strokeStyle = 'rgba(241,237,227,0.25)';
        g.lineWidth = 1;
        g.beginPath();
        g.roundRect(right + 0.5, y + 0.5, 95, 83, 14);
        g.stroke();
      }
      label(name, right + 120, y + 30, BRAND.paper, `700 18px ${sans}`);
      label(hex.toUpperCase(), right + 120, y + 54, 'rgba(241,237,227,0.6)', `500 14px ${mono}`);
      label(role, right + 120, y + 76, 'rgba(241,237,227,0.75)', `500 14px ${sans}`);
    });

    // ── app icon ──
    /** Icon art: the mascot on a coloured tile, drawn at the exact output size. */
    const iconArt = (key, bg, size) => {
      const c = document.createElement('canvas');
      c.width = c.height = size;
      const ig = c.getContext('2d');
      ig.fillStyle = bg;
      ig.fillRect(0, 0, size, size);
      const img = art[key];
      const k = (size * 0.84) / Math.max(img.width, img.height);
      ig.imageSmoothingQuality = 'high';
      ig.drawImage(img, (size - img.width * k) / 2, (size - img.height * k) / 2 + size * 0.02, img.width * k, img.height * k);
      return c;
    };
    const icons = [
      (size) => iconArt('idle', BRAND.paper, size),
      (size) => iconArt('idle-sticker', BRAND.ink, size),
    ];
    const iconAt = (make, x, y, size) => {
      g.save();
      g.beginPath();
      g.roundRect(x, y, size, size, size * 0.22);
      g.clip();
      g.drawImage(make(size), x, y);
      g.restore();
    };
    icons.forEach((icon, i) => {
      const y = 210 + i * 170;
      iconAt(icon, 1370, y, 128);
      iconAt(icon, 1508, y + 20, 48);
      iconAt(icon, 1516, y + 84, 32);
      if (i === 1) {
        g.strokeStyle = 'rgba(241,237,227,0.25)';
        g.lineWidth = 1;
        g.beginPath();
        g.roundRect(1370.5, y + 0.5, 127, 127, 128 * 0.22);
        g.stroke();
      }
      label(i === 0 ? '기본 · Paper' : '다크 · Ink', 1370, y + 150, 'rgba(241,237,227,0.6)', `600 12px ${mono}`);
    });
    label('앱 아이콘', 1370, 190);

    // ── poses ──
    label('표정과 쓰임', 40, 690);
    const poses = [
      ['idle', '기본 · 빈 화면'],
      ['happy', '완료 · 내보내기 끝'],
      ['sleep', '오프라인 · 쉬는 중'],
      ['ball', '로딩 · 처리 중'],
    ];
    for (let i = 0; i < poses.length; i++) {
      const x = 40 + i * 225;
      card(x, 705, 210, 190, BRAND.paper);
      place(poses[i][0], x + 15, 715, 180, 150);
      label(poses[i][1], x + 14, 885, 'rgba(14,14,16,0.75)', `600 13px ${sans}`);
    }

    // ── one mascot, every look ──
    label('프리셋을 바꾸면 바이어도 바뀝니다', 960, 690);
    const looks = ['Riso Zine', 'Handheld LCD', 'Amber Terminal', 'Newsprint', 'CMYK Print', 'Mac Desktop'];
    for (let i = 0; i < looks.length; i++) {
      const p = BUILTIN_PRESETS.find((x) => x.name === looks[i]);
      const col = i % 3;
      const row = Math.floor(i / 3);
      const x = 960 + col * 205;
      const y = 705 + row * 230;
      const ps = Math.max(1, p.settings.pixelSize);
      const n = Math.round(190 / ps);
      const img = await dithered('idle', n, n, p.settings, '#d9d4c8');
      g.save();
      g.beginPath();
      g.roundRect(x, y, 190, 190, 12);
      g.clip();
      blit(img, x, y, 190, 190);
      g.restore();
      label(looks[i], x + 4, y + 212, 'rgba(241,237,227,0.7)', `600 13px ${mono}`);
    }

    // ── principles ──
    const notes = [
      '바이어는 리소 핑크 픽셀 그림입니다. 어두운 배경에서는 종이색 테두리를 두른 스티커 버전을 씁니다.',
      '화면은 잉크와 종이색으로만 만들고, 색은 바이어의 Riso Pink 하나만 씁니다.',
      'UI 글꼴은 Inter와 JetBrains Mono를 유지하고, 워드마크는 5×7 픽셀 글자로 그립니다.',
    ];
    notes.forEach((n, i) => label(`·  ${n}`, 40, 960 + i * 30, 'rgba(241,237,227,0.75)', `500 16px ${sans}`));
    label('BACKBRUSH BRAND BOARD', 40, 1140, 'rgba(241,237,227,0.35)');

    return c.toDataURL('image/png').split(',')[1];
  });
  writeFileSync('docs/brand.png', Buffer.from(png, 'base64'));
  console.log('docs/brand.png');

  // ── icons ──
  const icons = await page.evaluate(async () => {
    const { mascotUrl, BRAND } = await import('/src/brand/mascot.ts');
    const img = new Image();
    img.src = mascotUrl('idle');
    await img.decode();
    /** Bayer on paper. `round` cuts rounded corners; `fill` is how much of the tile he covers. */
    const icon = (size, { round = false, fill = 0.84 } = {}) => {
      const c = document.createElement('canvas');
      c.width = c.height = size;
      const g = c.getContext('2d');
      g.fillStyle = BRAND.paper;
      g.beginPath();
      if (round) g.roundRect(0, 0, size, size, size * 0.22);
      else g.rect(0, 0, size, size);
      g.fill();
      // scale down in halving steps so small sizes stay crisp
      let src = img;
      let w = img.width;
      let h = img.height;
      const k = (size * fill) / Math.max(w, h);
      const target = img.width * k;
      while (target < w / 2) {
        const s = document.createElement('canvas');
        s.width = Math.round(w / 2);
        s.height = Math.round(h / 2);
        const sg = s.getContext('2d');
        sg.imageSmoothingQuality = 'high';
        sg.drawImage(src, 0, 0, s.width, s.height);
        src = s;
        w = s.width;
        h = s.height;
      }
      const dw = img.width * k;
      const dh = img.height * k;
      g.imageSmoothingQuality = 'high';
      g.drawImage(src, (size - dw) / 2, (size - dh) / 2 + size * 0.02, dw, dh);
      return c.toDataURL('image/png').split(',')[1];
    };
    return {
      'public/icons/icon-192.png': icon(192, { round: true }),
      'public/icons/icon-512.png': icon(512, { round: true }),
      'public/icons/maskable-512.png': icon(512, { fill: 0.66 }),
      'public/icons/apple-touch-icon.png': icon(180, { fill: 0.8 }),
      'public/favicon.png': icon(64, { round: true, fill: 0.9 }),
      ico16: icon(16, { round: true, fill: 0.96 }),
      ico32: icon(32, { round: true, fill: 0.92 }),
      ico48: icon(48, { round: true, fill: 0.9 }),
    };
  });
  for (const [path, b64] of Object.entries(icons)) if (path.startsWith('public/')) writeFileSync(path, Buffer.from(b64, 'base64'));
  writeFileSync('public/favicon.ico', ico([16, 32, 48].map((n) => Buffer.from(icons['ico' + n], 'base64'))));
  console.log('public/icons, public/favicon.png, public/favicon.ico');
  await browser.close();
} finally {
  server.kill();
}
