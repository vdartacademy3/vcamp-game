/**
 * Desktop Window Detector
 * Polls native OS window bounds via Tauri Win32 EnumWindows (`get_desktop_windows`).
 * Never fakes OS window geometry in browser mode (returns empty list cleanly).
 * Pauses automatically when companion is hidden, paused, or detection is disabled.
 */
import type { DesktopWindowInfo } from '../stores/desktopStore';
import { invokeDesktopCommand, isDesktopApp } from './desktopBridge';

export type WindowChangeEventType = 'opened' | 'closed' | 'moved' | 'updated';

export interface WindowChangeEvent {
  type: WindowChangeEventType;
  windows: DesktopWindowInfo[];
  changedWindow?: DesktopWindowInfo;
}

type WindowFetcher = () => Promise<DesktopWindowInfo[]>;

async function defaultNativeFetcher(): Promise<DesktopWindowInfo[]> {
  if (!isDesktopApp()) return [];
  try {
    const result = await invokeDesktopCommand<DesktopWindowInfo[]>('get_desktop_windows', undefined, []);
    return Array.isArray(result) ? result : [];
  } catch {
    return [];
  }
}

export class DesktopWindowDetector {
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private isPolling = false;
  private inFlight = false;
  private windows: DesktopWindowInfo[] = [];
  private prevMap = new Map<number, DesktopWindowInfo>();
  private listeners = new Set<(evt: WindowChangeEvent) => void>();
  private fetcher: WindowFetcher;
  private intervalMs: number;

  constructor(fetcher: WindowFetcher = defaultNativeFetcher, intervalMs = 260) {
    this.fetcher = fetcher;
    this.intervalMs = intervalMs;
  }

  public isSupported(): boolean {
    return isDesktopApp() || this.fetcher !== defaultNativeFetcher;
  }

  public getWindows(): DesktopWindowInfo[] {
    return this.windows;
  }

  public subscribe(cb: (evt: WindowChangeEvent) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  private emit(evt: WindowChangeEvent): void {
    this.listeners.forEach((cb) => cb(evt));
  }

  public async pollOnce(): Promise<DesktopWindowInfo[]> {
    if (this.inFlight) return this.windows;
    this.inFlight = true;
    try {
      const next = await this.fetcher();
      const valid = next.filter(
        (w) => !w.is_minimized && w.width >= 100 && w.height >= 60 && w.title.trim().length > 0
      );
      this.diffAndUpdate(valid);
      return this.windows;
    } finally {
      this.inFlight = false;
    }
  }

  private diffAndUpdate(next: DesktopWindowInfo[]): void {
    const nextMap = new Map<number, DesktopWindowInfo>();
    for (const w of next) {
      nextMap.set(w.hwnd, w);
    }

    let openedWin: DesktopWindowInfo | undefined;
    let closedWin: DesktopWindowInfo | undefined;
    let movedWin: DesktopWindowInfo | undefined;

    for (const [hwnd, w] of nextMap) {
      const prev = this.prevMap.get(hwnd);
      if (!prev) {
        openedWin = w;
      } else if (
        Math.abs(prev.x - w.x) > 2 ||
        Math.abs(prev.y - w.y) > 2 ||
        Math.abs(prev.width - w.width) > 2
      ) {
        movedWin = w;
      }
    }

    for (const [hwnd, prev] of this.prevMap) {
      if (!nextMap.has(hwnd)) {
        closedWin = prev;
      }
    }

    this.prevMap = nextMap;
    this.windows = next;

    if (openedWin) {
      this.emit({ type: 'opened', windows: next, changedWindow: openedWin });
    } else if (closedWin) {
      this.emit({ type: 'closed', windows: next, changedWindow: closedWin });
    } else if (movedWin) {
      this.emit({ type: 'moved', windows: next, changedWindow: movedWin });
    } else {
      this.emit({ type: 'updated', windows: next });
    }
  }

  public start(): void {
    if (this.isPolling) return;
    this.isPolling = true;
    void this.pollOnce();
    this.pollTimer = setInterval(() => {
      void this.pollOnce();
    }, this.intervalMs);
  }

  public stop(): void {
    this.isPolling = false;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  public clear(): void {
    this.stop();
    this.windows = [];
    this.prevMap.clear();
  }
}

export const desktopWindowDetector = new DesktopWindowDetector();
