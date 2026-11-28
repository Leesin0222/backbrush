import { normalizeSettings, type Settings } from '../engine/settings';

export type ChangeKind = 'value' | 'structure';
type Listener = (kind: ChangeKind) => void;

const STORAGE_KEY = 'backbrush.settings.v1';
const HISTORY_LIMIT = 100;

/** Holds the current settings with debounced undo/redo snapshots and persistence. */
export class Store {
  settings: Settings;
  private listeners = new Set<Listener>();
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private snapshot: string;
  private timer = 0;

  constructor(initial: Settings) {
    this.settings = initial;
    this.snapshot = JSON.stringify(initial);
  }

  static restore(fallback: Settings): Store {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) return new Store(normalizeSettings(JSON.parse(raw)));
    } catch {
      /* ignore corrupt storage */
    }
    return new Store(fallback);
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Mutate settings in place. Structural changes rebuild the sidebar. */
  update(fn: (s: Settings) => void, kind: ChangeKind = 'value'): void {
    fn(this.settings);
    this.emit(kind);
    this.scheduleCommit();
  }

  replace(next: Settings): void {
    this.commitNow();
    this.settings = normalizeSettings(next);
    this.emit('structure');
    this.commitNow();
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0 || this.pendingChange();
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  undo(): void {
    this.commitNow();
    const prev = this.undoStack.pop();
    if (!prev) return;
    this.redoStack.push(this.snapshot);
    this.snapshot = prev;
    this.settings = normalizeSettings(JSON.parse(prev));
    this.emit('structure');
    this.persist();
  }

  redo(): void {
    this.commitNow();
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(this.snapshot);
    this.snapshot = next;
    this.settings = normalizeSettings(JSON.parse(next));
    this.emit('structure');
    this.persist();
  }

  private pendingChange(): boolean {
    return JSON.stringify(this.settings) !== this.snapshot;
  }

  private emit(kind: ChangeKind): void {
    for (const l of this.listeners) l(kind);
  }

  private scheduleCommit(): void {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.commitNow(), 350);
  }

  private commitNow(): void {
    clearTimeout(this.timer);
    const json = JSON.stringify(this.settings);
    if (json === this.snapshot) return;
    this.undoStack.push(this.snapshot);
    if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift();
    this.redoStack = [];
    this.snapshot = json;
    this.persist();
  }

  private persist(): void {
    try {
      localStorage.setItem(STORAGE_KEY, this.snapshot);
    } catch {
      /* storage full or unavailable */
    }
  }
}
