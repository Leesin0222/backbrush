import type { App } from './app';
import { toast } from './dom';
import { t } from './i18n';

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/** Offline support, the install button and files shared from other apps. */
export class Pwa {
  private installEvent: InstallPromptEvent | null = null;

  constructor(private app: App) {}

  get canInstall(): boolean {
    return this.installEvent !== null;
  }

  /** Resolves true when the app opened with a file from the share sheet. */
  start(): Promise<boolean> {
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      this.installEvent = e as InstallPromptEvent;
      this.app.chrome.buildTopbar();
    });
    // everything runs locally, so going offline only matters for Lospec imports
    const offline = () => toast(t('You’re offline. Backbrush keeps working.'), 'info', 'sleep');
    window.addEventListener('offline', offline);
    if (!navigator.onLine) offline();
    window.addEventListener('appinstalled', () => {
      this.installEvent = null;
      this.app.chrome.buildTopbar();
    });
    if (import.meta.env.PROD && 'serviceWorker' in navigator) {
      const hadController = !!navigator.serviceWorker.controller;
      navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('Service worker registration failed', err));
      // a new version took over: the page still runs the old code until reload
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (hadController) toast(t('Backbrush was updated. Reload to use the new version.'));
      });
    }
    return this.receiveSharedFile();
  }

  async install(): Promise<void> {
    const e = this.installEvent;
    if (!e) return;
    await e.prompt();
    await e.userChoice;
    this.installEvent = null;
    this.app.chrome.buildTopbar();
  }

  /** Opens a file handed over by the OS share sheet (see share_target in the manifest). */
  private async receiveSharedFile(): Promise<boolean> {
    const params = new URLSearchParams(location.search);
    if (!params.has('shared') || !('caches' in window)) return false;
    history.replaceState(null, '', location.pathname);
    try {
      const cache = await caches.open('backbrush-share');
      const res = await cache.match('shared-file');
      if (!res) return false;
      await cache.delete('shared-file');
      const name = decodeURIComponent(res.headers.get('x-file-name') ?? 'shared');
      const blob = await res.blob();
      await this.app.loadFile(new File([blob], name, { type: blob.type }));
      return true;
    } catch {
      toast(t('Could not open the shared file'), 'error');
      return false;
    }
  }
}
