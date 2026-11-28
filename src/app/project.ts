import { normalizeSettings, type Settings } from '../engine/settings';

/** Projects bundle settings with the source media so work can be reopened later. */
export interface ProjectFile {
  app: 'backbrush';
  kind: 'project';
  version: 1;
  name: string;
  settings: Settings;
  ui?: { maxSize?: number };
  source?: { name: string; type: string; data: string };
}

/** Media larger than this is not embedded (settings are still saved). */
export const MAX_EMBED_BYTES = 200 * 1024 * 1024;

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

export async function buildProject(
  name: string,
  settings: Settings,
  ui: { maxSize: number },
  source: { name: string; file: Blob | null },
): Promise<{ blob: Blob; embedded: boolean }> {
  const p: ProjectFile = { app: 'backbrush', kind: 'project', version: 1, name, settings, ui };
  const embedded = !!source.file && source.file.size <= MAX_EMBED_BYTES;
  if (embedded) p.source = { name: source.name, type: source.file!.type || 'application/octet-stream', data: await blobToDataUrl(source.file!) };
  return { blob: new Blob([JSON.stringify(p)], { type: 'application/json' }), embedded };
}

export function isProject(raw: unknown): raw is ProjectFile {
  return typeof raw === 'object' && raw !== null && (raw as ProjectFile).app === 'backbrush' && (raw as ProjectFile).kind === 'project';
}

export async function readProject(raw: ProjectFile): Promise<{ settings: Settings; maxSize?: number; file: File | null }> {
  let file: File | null = null;
  if (raw.source && typeof raw.source.data === 'string' && raw.source.data.startsWith('data:')) {
    const blob = await (await fetch(raw.source.data)).blob();
    file = new File([blob], raw.source.name || 'source', { type: raw.source.type || blob.type });
  }
  const maxSize = [512, 1024, 2048, 4096].includes(raw.ui?.maxSize ?? 0) ? raw.ui!.maxSize : undefined;
  return { settings: normalizeSettings(raw.settings), maxSize, file };
}
