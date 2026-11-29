import { hexToRgb } from './color';

const hexName = (c: string) => '#' + hexToRgb(c).map((v) => v.toString(16).padStart(2, '0')).join('');

/** GIMP palette (.gpl), also read by Inkscape, Krita and Aseprite. */
export function paletteGpl(colors: string[], name: string): string {
  const lines = [
    'GIMP Palette',
    `Name: ${name.replace(/[\r\n]+/g, ' ').trim() || 'Backbrush'}`,
    `Columns: ${Math.min(16, colors.length)}`,
    '#',
  ];
  for (const c of colors) {
    const [r, g, b] = hexToRgb(c);
    lines.push(`${String(r).padStart(3)} ${String(g).padStart(3)} ${String(b).padStart(3)}\t${hexName(c)}`);
  }
  return lines.join('\n') + '\n';
}

/** Length-prefixed, null-terminated UTF-16BE string as used by ASE. */
function aseString(s: string): Uint8Array {
  const units = s.length + 1;
  const out = new Uint8Array(2 + units * 2);
  const view = new DataView(out.buffer);
  view.setUint16(0, units);
  for (let i = 0; i < s.length; i++) view.setUint16(2 + i * 2, s.charCodeAt(i));
  return out;
}

/**
 * Adobe Swatch Exchange v1.0 (.ase) for Photoshop, Illustrator and InDesign:
 * one group named `name` holding an RGB swatch (type "normal") per colour.
 */
export function paletteAse(colors: string[], name: string): Uint8Array {
  const blocks: { type: number; body: Uint8Array }[] = [];
  blocks.push({ type: 0xc001, body: aseString(name || 'Backbrush') });
  for (const c of colors) {
    const label = aseString(hexName(c));
    const body = new Uint8Array(label.length + 4 + 12 + 2);
    const view = new DataView(body.buffer);
    body.set(label, 0);
    body.set([0x52, 0x47, 0x42, 0x20], label.length); // 'RGB '
    hexToRgb(c).forEach((v, i) => view.setFloat32(label.length + 4 + i * 4, v / 255));
    view.setUint16(label.length + 16, 2); // colour type: normal
    blocks.push({ type: 0x0001, body });
  }
  blocks.push({ type: 0xc002, body: new Uint8Array(0) });

  const out = new Uint8Array(12 + blocks.reduce((s, b) => s + 6 + b.body.length, 0));
  const view = new DataView(out.buffer);
  out.set([0x41, 0x53, 0x45, 0x46], 0); // 'ASEF'
  view.setUint16(4, 1);
  view.setUint16(6, 0);
  view.setUint32(8, blocks.length);
  let p = 12;
  for (const b of blocks) {
    view.setUint16(p, b.type);
    view.setUint32(p + 2, b.body.length);
    out.set(b.body, p + 6);
    p += 6 + b.body.length;
  }
  return out;
}
