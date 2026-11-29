import type { App } from './app';
import { askConfirm, askText, showCopyDialog } from './dialog';
import { baseName, download, pickFiles, toast } from './dom';
import { t } from './i18n';
import { BUILTIN_PRESETS, loadUserPresets, parsePresetFile, presetFile, saveUserPresets, type Preset } from './presets';
import { lookFromHash, lookUrl } from './share';

/** Built-in and user presets, preset files, and share links. */
export class PresetController {
  user: Preset[] = loadUserPresets();

  constructor(private app: App) {}

  all(): Preset[] {
    return [...BUILTIN_PRESETS, ...this.user];
  }

  apply(id: string): void {
    const p = this.all().find((x) => x.id === id);
    if (!p) return;
    this.app.ui.presetId = id;
    this.app.store.replace(structuredClone(p.settings));
    // the gallery and the welcome page apply presets too: keep the top-bar picker in sync
    this.app.chrome.buildTopbar();
    toast(t('Preset: {name}', { name: p.name }));
  }

  async save(): Promise<void> {
    const name = await askText('Save preset', t('My preset'), 'Saved in this browser. Use Copy link to share it.');
    if (!name) return;
    const p: Preset = { id: 'user:' + Date.now().toString(36), name, builtin: false, settings: structuredClone(this.app.s) };
    this.user.push(p);
    saveUserPresets(this.user);
    this.app.ui.presetId = p.id;
    this.app.chrome.buildTopbar();
    toast(t('Saved preset “{name}”', { name }));
  }

  async remove(): Promise<void> {
    const p = this.user.find((x) => x.id === this.app.ui.presetId);
    if (!p || !(await askConfirm(t('Delete preset “{name}”?', { name: p.name }), 'This cannot be undone.'))) return;
    this.user = this.user.filter((x) => x !== p);
    saveUserPresets(this.user);
    this.app.ui.presetId = '';
    this.app.chrome.buildTopbar();
  }

  async importFile(): Promise<void> {
    const [file] = await pickFiles('.json,application/json');
    if (!file) return;
    try {
      const { name, settings } = parsePresetFile(await file.text());
      const p: Preset = { id: 'user:' + Date.now().toString(36), name, builtin: false, settings };
      this.user.push(p);
      saveUserPresets(this.user);
      this.app.chrome.buildTopbar();
      this.apply(p.id);
    } catch {
      toast(t('That file is not a valid preset'), 'error');
    }
  }

  downloadFile(): void {
    const p = this.all().find((x) => x.id === this.app.ui.presetId);
    const name = p?.name ?? 'backbrush-preset';
    download(presetFile(name, this.app.s), `${baseName(name).replace(/\s+/g, '-').toLowerCase()}.json`);
  }

  /** Copies a link that opens Backbrush with the current look (not the image). */
  async copyLink(): Promise<void> {
    const url = lookUrl(this.app.s);
    try {
      await navigator.clipboard.writeText(url);
      toast(t('Link copied. Anyone who opens it gets this look'));
    } catch {
      showCopyDialog(t('Share this look'), url, t('Anyone who opens this link gets your settings. Images are never uploaded.'));
    }
  }

  /** Applies a look from `#look=…` on startup, then cleans the URL. */
  applyFromUrl(): boolean {
    try {
      const look = lookFromHash();
      if (!look) return false;
      this.app.ui.presetId = '';
      this.app.store.replace(look);
      history.replaceState(null, '', location.pathname + location.search);
      toast(t('Loaded a shared look'));
      return true;
    } catch {
      toast(t('That share link is invalid or from a newer version'), 'error');
      return false;
    }
  }
}
