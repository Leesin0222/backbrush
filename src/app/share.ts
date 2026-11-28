import { deflateSync, inflateSync, strFromU8, strToU8 } from 'fflate';
import { normalizeSettings, type Settings } from '../engine/settings';

/** URL-safe base64 without padding. */
function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(s: string): Uint8Array {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const PREFIX = 'look=';

/** Compact, versioned encoding of a look (settings only, never the image). */
export function encodeLook(s: Settings): string {
  return '1' + toBase64Url(deflateSync(strToU8(JSON.stringify(s)), { level: 9 }));
}

export function decodeLook(code: string): Settings {
  if (!code.startsWith('1')) throw new Error('Unsupported link version');
  return normalizeSettings(JSON.parse(strFromU8(inflateSync(fromBase64Url(code.slice(1))))));
}

export function lookUrl(s: Settings, base = location.href): string {
  const u = new URL(base);
  u.hash = PREFIX + encodeLook(s);
  return u.toString();
}

/** The look encoded in the current URL hash, if any. */
export function lookFromHash(hash = location.hash): Settings | null {
  const m = hash.replace(/^#/, '');
  if (!m.startsWith(PREFIX)) return null;
  return decodeLook(m.slice(PREFIX.length));
}
