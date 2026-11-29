import { evaluate, pathLabel, pathRange, upsertKey, type Keyframe } from '../engine/keyframes';
import type { App } from './app';
import { clear, h } from './dom';
import { t } from './i18n';
import { cssVar, onThemeChange } from './theme';

const HIT = 7;

/**
 * Keyframe curve editor: one lane per track showing the value over time.
 * Drag a key to move it in time and value, double-click empty space to add a key,
 * double-click or right-click a key to delete it, click empty space to seek.
 */
export class CurveEditor {
  open = false;
  private host = document.getElementById('curves')!;
  private lanes: { path: string; canvas: HTMLCanvasElement }[] = [];

  constructor(private app: App) {
    onThemeChange(() => this.draw());
  }

  toggle(force?: boolean): void {
    this.open = force ?? !this.open;
    this.host.hidden = !this.open;
    this.app.chrome.updateToolbar();
    this.rebuild();
  }

  /** Rebuilds lanes (tracks added or removed). */
  rebuild(): void {
    clear(this.host);
    this.lanes = [];
    if (!this.open) return;
    const tracks = Object.keys(this.app.s.keyframes);
    this.host.append(
      h(
        'div',
        { class: 'curves-head' },
        h('span', { class: 'title' }, t('Curves')),
        h('span', { class: 'hint' }, t('Drag keys to change time and value · double-click to add or remove · click to seek')),
        h('button', { class: 'btn icon tiny', title: t('Close'), 'aria-label': t('Close'), onclick: () => this.toggle(false) }, '×'),
      ),
    );
    if (!tracks.length) {
      this.host.append(h('p', { class: 'hint curves-empty' }, t('No keyframes yet. Click ◇ next to any slider to animate it.')));
      return;
    }
    const body = h('div', { class: 'curves-body' });
    for (const path of tracks) {
      const canvas = h('canvas', { class: 'lane', 'aria-label': pathLabel(this.app.s, path), role: 'img' });
      this.bind(path, canvas);
      body.append(h('div', { class: 'lane-row' }, h('span', { class: 'lane-name', title: path }, pathLabel(this.app.s, path)), canvas));
      this.lanes.push({ path, canvas });
    }
    this.host.append(body);
    requestAnimationFrame(() => this.draw());
  }

  /** Redraws curves and the playhead (cheap; called as time moves). */
  draw(): void {
    if (!this.open) return;
    const dur = this.app.duration || 1;
    const now = this.app.currentFrameTime().time;
    const key = cssVar('--key');
    const text = cssVar('--text');
    const grid = cssVar('--line');
    for (const { path, canvas } of this.lanes) {
      const keys = this.app.s.keyframes[path];
      if (!keys) continue;
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth;
      const hgt = canvas.clientHeight;
      if (!w) continue;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(hgt * dpr);
      const g = canvas.getContext('2d')!;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, hgt);
      const [lo, hi] = pathRange(this.app.s, path);
      const x = (time: number) => (time / dur) * (w - 2 * HIT) + HIT;
      const y = (v: number) => hgt - 6 - ((v - lo) / (hi - lo || 1)) * (hgt - 12);
      // grid
      g.strokeStyle = grid;
      g.beginPath();
      for (let k = 0; k <= 4; k++) {
        const gx = Math.round(x((dur * k) / 4)) + 0.5;
        g.moveTo(gx, 0);
        g.lineTo(gx, hgt);
      }
      g.stroke();
      // curve
      g.strokeStyle = key;
      g.lineWidth = 1.5;
      g.beginPath();
      for (let px = HIT; px <= w - HIT; px++) {
        const v = evaluate(keys, ((px - HIT) / (w - 2 * HIT)) * dur);
        if (px === HIT) g.moveTo(px, y(v));
        else g.lineTo(px, y(v));
      }
      g.stroke();
      // keys
      for (const k of keys) {
        g.fillStyle = key;
        g.save();
        g.translate(x(k.t), y(k.v));
        g.rotate(Math.PI / 4);
        g.fillRect(-4, -4, 8, 8);
        g.restore();
      }
      // playhead
      g.strokeStyle = text;
      g.lineWidth = 1;
      g.beginPath();
      const px = Math.round(x(now)) + 0.5;
      g.moveTo(px, 0);
      g.lineTo(px, hgt);
      g.stroke();
    }
  }

  private bind(path: string, canvas: HTMLCanvasElement): void {
    const app = this.app;
    const geom = () => {
      const r = canvas.getBoundingClientRect();
      const dur = app.duration || 1;
      const [lo, hi] = pathRange(app.s, path);
      return {
        r,
        toTime: (cx: number) => Math.max(0, Math.min(dur, ((cx - r.left - HIT) / (r.width - 2 * HIT)) * dur)),
        toValue: (cy: number) => Math.max(lo, Math.min(hi, lo + ((r.height - 6 - (cy - r.top)) / (r.height - 12)) * (hi - lo))),
        keyX: (k: Keyframe) => r.left + HIT + (k.t / dur) * (r.width - 2 * HIT),
        keyY: (k: Keyframe) => r.top + r.height - 6 - ((k.v - lo) / (hi - lo || 1)) * (r.height - 12),
      };
    };
    const snap = (time: number) => {
      const fps = Math.max(1, app.s.animation.fps);
      return app.source.kind === 'image' ? Math.round(time * fps) / fps : time;
    };
    const eps = () => 0.5 / Math.max(1, app.s.animation.fps);
    const hit = (e: MouseEvent) => {
      const gm = geom();
      const keys = app.s.keyframes[path] ?? [];
      return keys.findIndex((k) => Math.abs(gm.keyX(k) - e.clientX) <= HIT && Math.abs(gm.keyY(k) - e.clientY) <= HIT);
    };

    let drag: { index: number } | null = null;
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const i = hit(e);
      if (i < 0) {
        void app.seek(snap(geom().toTime(e.clientX)));
        return;
      }
      canvas.setPointerCapture(e.pointerId);
      drag = { index: i };
    });
    canvas.addEventListener('pointermove', (e) => {
      canvas.style.cursor = drag || hit(e) >= 0 ? 'grab' : 'crosshair';
      if (!drag) return;
      const gm = geom();
      const i = drag.index;
      const v = gm.toValue(e.clientY);
      app.store.update((s) => {
        const keys = (s.keyframes[path] ?? []).map((k) => ({ ...k }));
        if (!keys[i]) return;
        // a key stays between its neighbours, so dragging never reorders or merges keys
        const gap = app.source.kind === 'image' ? 1 / Math.max(1, app.s.animation.fps) : 0.01;
        const lo = i > 0 ? keys[i - 1].t + gap : 0;
        const hi = i < keys.length - 1 ? keys[i + 1].t - gap : app.duration || 1;
        keys[i].t = Math.max(lo, Math.min(hi, snap(gm.toTime(e.clientX))));
        keys[i].v = v;
        s.keyframes[path] = keys;
      });
      app.kf.refreshControls();
      app.chrome.updateMarkers();
    });
    const end = () => {
      if (!drag) return;
      drag = null;
      app.refresh(true); // update key chips in the sidebar
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    const remove = (i: number) =>
      app.store.update((s) => {
        const keys = (s.keyframes[path] ?? []).filter((_, k) => k !== i);
        if (keys.length) s.keyframes[path] = keys;
        else delete s.keyframes[path];
      }, 'structure');
    canvas.addEventListener('dblclick', (e) => {
      const i = hit(e);
      if (i >= 0) return remove(i);
      const time = snap(geom().toTime(e.clientX));
      const keys = app.s.keyframes[path] ?? [];
      app.store.update((s) => {
        s.keyframes[path] = upsertKey(keys, time, evaluate(keys, time), eps());
      }, 'structure');
    });
    canvas.addEventListener('contextmenu', (e) => {
      const i = hit(e);
      if (i < 0) return;
      e.preventDefault();
      remove(i);
    });
  }
}
