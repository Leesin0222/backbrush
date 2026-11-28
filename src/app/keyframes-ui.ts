import { evaluate, getPath, keyAt, pruneTracks, removeKeyAt, upsertKey } from '../engine/keyframes';
import type { Settings } from '../engine/settings';
import type { App } from './app';
import type { KeyframeHooks } from './controls';

/** Connects keyframe tracks to sidebar controls and the playhead. */
export class KeyframeController {
  /** Live updaters for keyframed sliders, rebuilt with the sidebar. */
  private bindings = new Map<string, (v: number, atKey: boolean) => void>();
  private stale = false;

  constructor(private app: App) {}

  private get eps(): number {
    return 0.5 / Math.max(1, this.app.s.animation.fps);
  }

  /** Playhead time that keys are written at (snapped to frames for stills). */
  time(): number {
    return this.app.currentFrameTime().time;
  }

  resetBindings(): void {
    this.bindings.clear();
  }

  hooks(path: string): KeyframeHooks {
    const track = this.app.s.keyframes[path];
    return {
      state: !track?.length ? 'none' : keyAt(track, this.time(), this.eps) ? 'key' : 'track',
      toggle: () => this.toggle(path),
      bind: (fn) => this.bindings.set(path, fn),
    };
  }

  /** What a control should show: the animated value when the parameter is keyframed. */
  display(path: string, fallback: number): number {
    const track = this.app.s.keyframes[path];
    return track?.length ? evaluate(track, this.time()) : fallback;
  }

  toggle(path: string): void {
    const t = this.time();
    const eps = this.eps;
    this.app.store.update((s) => {
      const track = s.keyframes[path];
      if (track && keyAt(track, t, eps)) {
        const rest = removeKeyAt(track, t, eps);
        if (rest.length) s.keyframes[path] = rest;
        else delete s.keyframes[path];
      } else {
        const v = track?.length ? evaluate(track, t) : (getPath(s, path) ?? 0);
        s.keyframes[path] = upsertKey(track, t, v, eps);
      }
    }, 'structure');
  }

  /** Slider input for a keyframeable parameter: writes a key when it is animated. */
  set(path: string, v: number, setStatic: (s: Settings) => void): void {
    const animated = !!this.app.s.keyframes[path]?.length;
    this.app.store.update((s) => {
      const track = s.keyframes[path];
      if (track?.length) s.keyframes[path] = upsertKey(track, this.time(), v, this.eps);
      else setStatic(s);
    });
    if (animated) {
      this.app.chrome.updateMarkers();
      // the key list in the sidebar is now stale; rebuild once the drag ends
      this.stale = true;
      if (!this.app.isInteracting) this.flush();
    }
  }

  flush(): void {
    if (!this.stale) return;
    this.stale = false;
    this.app.refresh(true);
  }

  /** Drops tracks whose target no longer exists (call after removing effects). */
  prune(s: Settings): void {
    s.keyframes = pruneTracks(s);
  }

  /** Pushes animated values into bound sliders as the playhead moves. */
  refreshControls(): void {
    if (!this.bindings.size) return;
    const t = this.time();
    for (const [path, fn] of this.bindings) {
      const track = this.app.s.keyframes[path];
      if (track?.length) fn(evaluate(track, t), !!keyAt(track, t, this.eps));
    }
  }
}
