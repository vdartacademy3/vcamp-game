/**
 * Unified Electron Desktop Native Bridge
 * Routes native desktop commands & DPAPI secure secret storage cleanly through
 * contextBridge (window.vcampDesktop), degrading safely in browser mode.
 */

export interface VCampDesktopApi {
  isElectron: boolean;
  platform: string;
  appVersion: string;
  startedMinimized?: boolean;
  gameTestMode?: boolean;
  getBackendUrl: () => string;
  invoke: <T = unknown>(channel: string, payload?: Record<string, unknown>) => Promise<T>;
  on: <T = unknown>(channel: string, listener: (payload: T) => void) => () => void;
  showNotification: (title: string, body: string) => void;
}

declare global {
  interface Window {
    vcampDesktop?: VCampDesktopApi;
  }
}

export function isElectronApp(): boolean {
  return typeof window !== 'undefined' && Boolean(window.vcampDesktop?.isElectron);
}

export function isDesktopApp(): boolean {
  return isElectronApp();
}

export function isStartedMinimized(): boolean {
  return typeof window !== 'undefined' && Boolean(window.vcampDesktop?.startedMinimized);
}

export function getBundledBackendUrl(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const url = window.vcampDesktop?.getBackendUrl?.();
    return url ? url.replace(/\/+$/, '') : null;
  } catch {
    return null;
  }
}

export async function invokeDesktopCommand<T>(
  command: string,
  args?: Record<string, unknown>,
  fallback?: T
): Promise<T> {
  if (isElectronApp()) {
    try {
      return await window.vcampDesktop!.invoke<T>(command, args);
    } catch (err) {
      if (fallback !== undefined) return fallback;
      throw err;
    }
  }
  return fallback as T;
}

export async function listenDesktopEvent<T = unknown>(
  eventName: string,
  callback: (payload: T) => void
): Promise<() => void> {
  if (isElectronApp()) {
    return window.vcampDesktop!.on<T>(eventName, callback);
  }
  return () => {};
}

export function showNativeDesktopNotification(title: string, body: string): void {
  if (isElectronApp()) {
    try {
      window.vcampDesktop!.showNotification(title, body);
      return;
    } catch {}
  }
  if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
    try {
      new Notification(title, { body });
    } catch {}
  }
}

// DPAPI-backed secret persistence inside Electron (never uses plain text files or localStorage for tokens)
export async function saveSecureSecret(key: string, value: string | null): Promise<boolean> {
  if (!isElectronApp()) return false;
  return invokeDesktopCommand<boolean>('save_secure_item', { key, value: value ?? '' }, false);
}

export async function loadSecureSecret(key: string): Promise<string | null> {
  if (!isElectronApp()) return null;
  return invokeDesktopCommand<string | null>('load_secure_item', { key }, null);
}

export async function deleteSecureSecret(key: string): Promise<boolean> {
  if (!isElectronApp()) return false;
  return invokeDesktopCommand<boolean>('delete_secure_item', { key }, false);
}
