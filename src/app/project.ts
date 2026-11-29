import { normalizeSettings, type Settings } from '../engine/settings';
import type { App } from './app';
import { baseName, download, toast } from './dom';
import { t } from './i18n';
import type { MaskOutside } from './mask';

/** Projects bundle settings with the source media so work can be reopened later. */
export interface ProjectFile {
  app: 'backbrush';
  kind: 'project';
  version: 1;
  name: string;
  settings: Settings;
  ui?: { maxSize?: number; range?: { start: number; end: number } };
  source?: { name: string; type: string; data: string };
  mask?: { data: string; invert: boolean; outside: MaskOutside; feather?: number };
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
  ui: ProjectFile['ui'],
  source: { name: string; file: Blob | null },
  mask?: ProjectFile['mask'],
): Promise<{ blob: Blob; embedded: boolean }> {
  const p: ProjectFile = { app: 'backbrush', kind: 'project', version: 1, name, settings, ui, mask };
  const embedded = !!source.file && source.file.size <= MAX_EMBED_BYTES;
  if (embedded) p.source = { name: source.name, type: source.file!.type || 'application/octet-stream', data: await blobToDataUrl(source.file!) };
  return { blob: new Blob([JSON.stringify(p)], { type: 'application/json' }), embedded };
}

export function isProject(raw: unknown): raw is ProjectFile {
  return typeof raw === 'object' && raw !== null && (raw as ProjectFile).app === 'backbrush' && (raw as ProjectFile).kind === 'project';
}

export async function readProject(
  raw: ProjectFile,
): Promise<{ settings: Settings; maxSize?: number; range?: { start: number; end: number }; file: File | null; mask?: ProjectFile['mask'] }> {
  let file: File | null = null;
  if (raw.source && typeof raw.source.data === 'string' && raw.source.data.startsWith('data:')) {
    const blob = await (await fetch(raw.source.data)).blob();
    file = new File([blob], raw.source.name || 'source', { type: raw.source.type || blob.type });
  }
  const maxSize = [512, 1024, 2048, 4096].includes(raw.ui?.maxSize ?? 0) ? raw.ui!.maxSize : undefined;
  const r = raw.ui?.range;
  const range = r && Number.isFinite(r.start) && Number.isFinite(r.end) ? { start: r.start, end: r.end } : undefined;
  const mask =
    raw.mask && typeof raw.mask.data === 'string' && raw.mask.data.startsWith('data:image/png')
      ? ({
          data: raw.mask.data,
          invert: !!raw.mask.invert,
          outside: raw.mask.outside === 'transparent' ? 'transparent' : 'original',
          feather: Number.isFinite(raw.mask.feather) ? Math.max(0, Math.min(200, raw.mask.feather!)) : 0,
        } as const)
      : undefined;
  return { settings: normalizeSettings(raw.settings), maxSize, range, file, mask };
}

/** Projects are JSON; sniff the header so files that lost their extension still open. */
export async function looksLikeProject(file: Blob): Promise<boolean> {
  if (file.type.startsWith('image/') || file.type.startsWith('video/')) return false;
  const head = await file.slice(0, 64).text();
  return /^\s*\{\s*"app"\s*:\s*"backbrush"/.test(head);
}

/** Save / open `.backbrush` projects for the running app. */
export class ProjectController {
  constructor(private app: App) {}

  async save(): Promise<void> {
    const app = this.app;
    if (app.source.kind === 'camera') toast(t('Camera input can’t be saved in a project, so only the settings are saved'));
    try {
      const name = baseName(app.source.name);
      const maskData = app.mask.toDataUrl();
      const { blob, embedded } = await buildProject(
        name,
        app.s,
        { maxSize: app.ui.maxSize, range: app.ui.range },
        { name: app.source.name, file: app.source.file },
        maskData ? { data: maskData, invert: app.mask.invert, outside: app.mask.outside, feather: app.mask.feather } : undefined,
      );
      download(blob, `${name}.backbrush`);
      toast(embedded ? t('Saved project · {size} MB', { size: (blob.size / 1024 / 1024).toFixed(1) }) : t('Saved project (settings only)'));
    } catch (e) {
      toast(e instanceof Error ? e.message : t('Could not save the project'), 'error');
    }
  }

  async open(file: File): Promise<void> {
    const app = this.app;
    try {
      const raw = JSON.parse(await file.text());
      if (!isProject(raw)) throw new Error(t('Not a Backbrush project'));
      const { settings, maxSize, range, file: media, mask } = await readProject(raw);
      if (maxSize) app.ui.maxSize = maxSize;
      if (media) await app.loadMedia(media, { quiet: true });
      if (range) app.ui.range = range;
      await app.mask.load(mask?.data, mask);
      app.ui.presetId = '';
      app.store.replace(settings);
      toast(t('Opened {name}', { name: raw.name || file.name }));
    } catch (e) {
      toast(e instanceof Error ? e.message : t('Could not open that project'), 'error');
    }
  }
}
