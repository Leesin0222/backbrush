import { ALGORITHMS } from '../engine/dither';
import type { App } from './app';
import { toast } from './dom';
import { t } from './i18n';
import { parsePresetFile } from './presets';

/** Window-level drag & drop, paste and keyboard shortcuts. */
export function bindInput(app: App): void {
  const stage = document.getElementById('stage')!;
  const overlay = document.getElementById('drop')!;
  let depth = 0;
  window.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    depth++;
    overlay.classList.add('show');
  });
  window.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1);
    if (!depth) overlay.classList.remove('show');
  });
  window.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
  });
  window.addEventListener('drop', (e) => {
    depth = 0;
    overlay.classList.remove('show');
    const file = e.dataTransfer?.files[0];
    if (!file) return;
    e.preventDefault();
    if (file.name.endsWith('.json')) {
      void file.text().then((text) => {
        try {
          app.store.replace(parsePresetFile(text).settings);
          toast(t('Preset loaded'));
        } catch {
          toast(t('Invalid preset file'), 'error');
        }
      });
    } else void app.loadFile(file);
  });
  window.addEventListener('paste', (e) => {
    const item = [...(e.clipboardData?.items ?? [])].find((i) => i.type.startsWith('image/'));
    const file = item?.getAsFile();
    if (file) void app.loadFile(new File([file], 'pasted.png', { type: file.type }));
  });

  window.addEventListener('keydown', (e) => {
    const target = e.target as HTMLElement;
    const tag = target.tagName;
    if (tag === 'INPUT' && !['range', 'checkbox'].includes((target as HTMLInputElement).type)) return;
    if (tag === 'SELECT' || tag === 'TEXTAREA' || target.isContentEditable) return;
    if (document.querySelector('.modal-backdrop, [aria-modal="true"]')) return;
    // Space and Enter belong to the focused button or disclosure
    if ((e.key === ' ' || e.key === 'Enter') && (tag === 'BUTTON' || tag === 'SUMMARY' || tag === 'A')) return;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    if (mod) {
      // while painting a mask, undo applies to mask strokes
      if (key === 'z' && app.mask.painting) e.shiftKey ? app.mask.redo() : app.mask.undo();
      else if (key === 'z') e.shiftKey ? app.store.redo() : app.store.undo();
      else if (key === 'y') app.store.redo();
      else if (key === 'o') void app.openFile();
      else if (key === 's') void app.project.save();
      else if (key === 'e') void app.exports.exportCurrent();
      else return;
      e.preventDefault();
      return;
    }
    switch (e.key) {
      case ' ':
        e.preventDefault();
        app.togglePlay();
        break;
      case 'b':
        app.toggleCompare();
        break;
      case 'f':
        app.viewer.fit();
        break;
      case '1':
        app.viewer.setZoom(1);
        break;
      case '2':
        app.viewer.setZoom(2);
        break;
      case '=':
      case '+':
        app.viewer.setZoom(app.viewer.zoom * 1.25);
        break;
      case '-':
        app.viewer.setZoom(app.viewer.zoom / 1.25);
        break;
      case 'r':
        app.randomize();
        break;
      case 'g':
        app.openGallery();
        break;
      case 'p':
        app.presetGallery.toggle();
        break;
      case 'm':
        app.mask.setPainting(!app.mask.painting);
        break;
      case 'k':
        app.curves.toggle();
        break;
      case 'i':
      case 'o':
        if (app.source.kind === 'video') app.setRangePoint(e.key === 'i' ? 'start' : 'end');
        break;
      case '[':
      case ']': {
        const d = e.key === ']' ? 1 : -1;
        app.store.update((s) => (s.pixelSize = Math.max(1, Math.min(16, s.pixelSize + d))), 'structure');
        break;
      }
      case ',':
      case '.': {
        const i = ALGORITHMS.findIndex((a) => a.id === app.s.dither.algorithm);
        const next = ALGORITHMS[(i + (e.key === '.' ? 1 : -1) + ALGORITHMS.length) % ALGORITHMS.length];
        app.store.update((s) => (s.dither.algorithm = next.id), 'structure');
        break;
      }
    }
  });
  stage.addEventListener('contextmenu', (e) => e.preventDefault());
}
