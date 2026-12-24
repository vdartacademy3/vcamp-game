import { get_autostart_enabled, set_autostart_enabled } from './tauriHelpers';
import { invokeDesktopCommand, isDesktopApp } from './desktopBridge';

const STORAGE_PREFIX = 'vcamp_store_';

function sanitizeKey(key: string): string {
  return key.replace(/[^a-zA-Z0-9_-]/g, '_');
}

export const localDataService = {
  isDesktopRuntime(): boolean {
    return isDesktopApp();
  },

  async getAppDataDir(): Promise<string> {
    if (isDesktopApp()) {
      const dir = await invokeDesktopCommand<string>('get_app_data_dir', undefined, '');
      if (dir) return dir;
    }
    return 'Browser LocalStorage';
  },

  async saveItem<T>(key: string, data: T): Promise<void> {
    const cleanKey = sanitizeKey(key);
    const json = JSON.stringify(data);
    try {
      localStorage.setItem(`${STORAGE_PREFIX}${cleanKey}`, json);
    } catch {}
    if (isDesktopApp()) {
      try {
        await invokeDesktopCommand('save_app_data', { key: cleanKey, payload: json });
      } catch {}
    }
  },

  async loadItem<T>(key: string, fallback: T): Promise<T> {
    const cleanKey = sanitizeKey(key);
    if (isDesktopApp()) {
      try {
        const raw = await invokeDesktopCommand<string | null>('load_app_data', { key: cleanKey }, null);
        if (raw) {
          localStorage.setItem(`${STORAGE_PREFIX}${cleanKey}`, raw);
          return JSON.parse(raw) as T;
        }
      } catch {}
    }
    try {
      const local = localStorage.getItem(`${STORAGE_PREFIX}${cleanKey}`);
      if (local) return JSON.parse(local) as T;
    } catch {}
    return fallback;
  },

  async deleteItem(key: string): Promise<void> {
    const cleanKey = sanitizeKey(key);
    try {
      localStorage.removeItem(`${STORAGE_PREFIX}${cleanKey}`);
    } catch {}
    if (isDesktopApp()) {
      try {
        await invokeDesktopCommand('delete_app_data', { key: cleanKey });
      } catch {}
    }
  },

  async getAutostartEnabled(): Promise<boolean> {
    return get_autostart_enabled();
  },

  async setAutostartEnabled(enabled: boolean): Promise<boolean> {
    return set_autostart_enabled(enabled);
  },
};
