/// <reference types="vite/client" />
import {
  deleteSecureSecret,
  getBundledBackendUrl,
  isElectronApp,
  loadSecureSecret,
  saveSecureSecret,
} from './desktopBridge';

export type ConnectionStatus = 'connected' | 'connecting' | 'reconnecting' | 'offline';

export interface CloudHealthResult {
  reachable: boolean;
  status: ConnectionStatus;
  database?: string;
  latencyMs?: number;
  message?: string;
}

const PRODUCTION_CLOUD_API_BASE = 'https://vdart-comp.onrender.com/api';

function normalizeApiBase(raw: string): string {
  const clean = (raw || '').trim().replace(/\/+$/, '');
  if (!clean) return '';
  return clean.endsWith('/api') ? clean : `${clean}/api`;
}

const CONFIGURED_URL = normalizeApiBase(
  (import.meta.env.VCAMP_API_BASE_URL as string | undefined) ||
    import.meta.env.VITE_API_BASE_URL ||
    import.meta.env.VITE_BACKEND_URL ||
    ''
);

const DEFAULT_BACKEND_URL =
  CONFIGURED_URL ||
  (import.meta.env.PROD || isElectronApp()
    ? PRODUCTION_CLOUD_API_BASE
    : 'http://127.0.0.1:8000/api');

const BACKEND_URL_KEY = 'vcamp_backend_url';
const SECURE_TOKEN_KEY = 'vcamp_jwt_token';
const LEGACY_TOKEN_KEY = 'vcamp_auth_token';

function isLoopbackUrl(url: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(url);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class ApiClient {
  private token: string | null = null;
  private connectionStatus: ConnectionStatus = 'connecting';
  private tokenHydrated = false;
  private unauthorizedRefresher: ((failedToken: string | null) => Promise<string | null>) | null = null;
  private refreshInFlight: Promise<string | null> | null = null;

  public setUnauthorizedRefresher(
    fn: ((failedToken: string | null) => Promise<string | null>) | null
  ): void {
    this.unauthorizedRefresher = fn;
  }

  private async runUnauthorizedRefresh(failedToken: string | null): Promise<string | null> {
    if (!this.unauthorizedRefresher) return null;
    if (this.refreshInFlight) return this.refreshInFlight;
    this.refreshInFlight = (async () => {
      try {
        return await this.unauthorizedRefresher!(failedToken);
      } catch {
        return null;
      } finally {
        this.refreshInFlight = null;
      }
    })();
    return this.refreshInFlight;
  }

  constructor() {
    // Purge any legacy plaintext JWT previously written to localStorage
    try {
      const legacy = localStorage.getItem(LEGACY_TOKEN_KEY);
      if (legacy && !isElectronApp()) {
        this.token = legacy;
      }
      if (isElectronApp() && legacy) {
        localStorage.removeItem(LEGACY_TOKEN_KEY);
      }
    } catch {}
  }

  private setConnectionStatus(status: ConnectionStatus): void {
    if (this.connectionStatus === status) return;
    this.connectionStatus = status;
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('vcamp:connection-status', { detail: { status } }));
    }
  }

  public getConnectionStatus(): ConnectionStatus {
    return this.connectionStatus;
  }

  public async hydrateToken(): Promise<string | null> {
    if (this.tokenHydrated && this.token) return this.token;
    if (isElectronApp()) {
      const secureTok = await loadSecureSecret(SECURE_TOKEN_KEY);
      this.token = secureTok || null;
    } else {
      try {
        this.token = sessionStorage.getItem(LEGACY_TOKEN_KEY) || localStorage.getItem(LEGACY_TOKEN_KEY);
      } catch {
        this.token = null;
      }
    }
    this.tokenHydrated = true;
    return this.token;
  }

  public getBaseUrl(): string {
    const preloadUrl = normalizeApiBase(getBundledBackendUrl() || '');
    try {
      const stored = normalizeApiBase(localStorage.getItem(BACKEND_URL_KEY) || '');
      if (stored && !(import.meta.env.PROD && isLoopbackUrl(stored))) {
        return stored;
      }
    } catch {}
    if (preloadUrl && !(import.meta.env.PROD && isLoopbackUrl(preloadUrl))) {
      return preloadUrl;
    }
    return DEFAULT_BACKEND_URL;
  }

  public getOriginUrl(): string {
    return this.getBaseUrl().replace(/\/api$/, '');
  }

  public setBaseUrl(url: string): void {
    const clean = normalizeApiBase(url) || DEFAULT_BACKEND_URL;
    try {
      localStorage.setItem(BACKEND_URL_KEY, clean);
    } catch {}
  }

  public setToken(token: string | null) {
    this.token = token;
    this.tokenHydrated = true;
    if (isElectronApp()) {
      try {
        localStorage.removeItem(LEGACY_TOKEN_KEY);
      } catch {}
      if (token && !token.startsWith('local_')) {
        void saveSecureSecret(SECURE_TOKEN_KEY, token);
      } else {
        void deleteSecureSecret(SECURE_TOKEN_KEY);
      }
      return;
    }

    try {
      if (token) {
        sessionStorage.setItem(LEGACY_TOKEN_KEY, token);
      } else {
        sessionStorage.removeItem(LEGACY_TOKEN_KEY);
        localStorage.removeItem(LEGACY_TOKEN_KEY);
      }
    } catch {}
  }

  public getToken(): string | null {
    return this.token;
  }

  public isLocalSession(): boolean {
    const tok = this.getToken();
    return !tok || tok.startsWith('local_');
  }

  public async checkCloudHealth(): Promise<CloudHealthResult> {
    const started = performance.now();
    this.setConnectionStatus('connecting');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch(`${this.getOriginUrl()}/health/ready`, {
        method: 'GET',
        signal: controller.signal,
      });
      const latencyMs = Math.round(performance.now() - started);
      if (res.ok) {
        const body = await res.json().catch(() => ({}));
        this.setConnectionStatus('connected');
        return {
          reachable: true,
          status: 'connected',
          database: body?.database,
          latencyMs,
          message: 'Connected to VCamp Cloud API',
        };
      }
      this.setConnectionStatus('offline');
      return {
        reachable: false,
        status: 'offline',
        latencyMs,
        message: `Backend health check returned HTTP ${res.status}`,
      };
    } catch {
      this.setConnectionStatus('offline');
      return {
        reachable: false,
        status: 'offline',
        latencyMs: Math.round(performance.now() - started),
        message: 'Unable to reach cloud backend (https://vdart-comp.onrender.com).',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  public async request<T = any>(endpoint: string, options: RequestInit = {}): Promise<T> {
    const headers: Record<string, string> = {
      ...(options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...((options.headers as Record<string, string>) || {}),
    };

    const token = this.getToken();
    if (token && !token.startsWith('local_')) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const base = this.getBaseUrl();
    const url = `${base}${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`;
    const method = (options.method || 'GET').toUpperCase();
    const isLongRoute =
      endpoint.includes('/conversations/') ||
      endpoint.includes('/questions/') ||
      endpoint.includes('/upload');
    const timeoutMs = isLongRoute ? 45000 : 15000;
    const maxRetries = method === 'GET' ? 2 : 1;

    const isAuthEndpoint =
      endpoint.includes('/auth/login') ||
      endpoint.includes('/auth/register') ||
      endpoint.includes('/attendance/device/resume-session');
    let retriedAfterRefresh = false;

    let lastErr: Error | null = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(url, {
          ...options,
          headers,
          signal: options.signal || controller.signal,
        });
        clearTimeout(timer);

        // Retry transient 502/503/504 errors (e.g. Render cold-start wake)
        if ((response.status === 502 || response.status === 503 || response.status === 504) && attempt < maxRetries) {
          this.setConnectionStatus('reconnecting');
          await sleep(600 * Math.pow(2, attempt));
          continue;
        }

        if (response.status === 401) {
          if (!isAuthEndpoint && !retriedAfterRefresh && this.unauthorizedRefresher) {
            retriedAfterRefresh = true;
            const refreshed = await this.runUnauthorizedRefresh(token);
            if (refreshed) {
              headers['Authorization'] = `Bearer ${refreshed}`;
              attempt -= 1;
              continue;
            }
          }
          this.setToken(null);
          if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
            window.dispatchEvent(new CustomEvent('vcamp:auth-unauthorized'));
          }
        }

        this.setConnectionStatus('connected');

        if (response.status === 429) {
          const retryAfter = response.headers.get('Retry-After');
          let detail = '';
          try {
            const d = await response.json();
            detail = d.detail || '';
          } catch {}
          throw new Error(
            detail || `Rate limit exceeded. Retry in ${retryAfter ? `${retryAfter}s` : 'a moment'}.`
          );
        }

        if (!response.ok) {
          let errorMsg = `HTTP Error ${response.status}`;
          try {
            const errorData = await response.json();
            errorMsg = errorData.detail || errorData.message || errorMsg;
          } catch {}
          throw new Error(errorMsg);
        }

        return response.json();
      } catch (err: any) {
        clearTimeout(timer);
        if (err?.name === 'AbortError') {
          lastErr = new Error('Request to VCamp cloud server timed out.');
        } else if (err instanceof TypeError || /network|fetch/i.test(String(err?.message || ''))) {
          lastErr = new Error('Network error reaching VCamp cloud backend.');
        } else {
          throw err;
        }
        if (attempt < maxRetries) {
          this.setConnectionStatus('reconnecting');
          await sleep(600 * Math.pow(2, attempt));
          continue;
        }
      }
    }

    this.setConnectionStatus('offline');
    throw lastErr || new Error('Unable to reach VCamp cloud backend server.');
  }

  public get<T = any>(endpoint: string) {
    return this.request<T>(endpoint, { method: 'GET' });
  }

  public post<T = any>(endpoint: string, data?: any) {
    return this.request<T>(endpoint, {
      method: 'POST',
      body: data ? JSON.stringify(data) : undefined,
    });
  }

  public put<T = any>(endpoint: string, data?: any) {
    return this.request<T>(endpoint, {
      method: 'PUT',
      body: data ? JSON.stringify(data) : undefined,
    });
  }

  public patch<T = any>(endpoint: string, data?: any) {
    return this.request<T>(endpoint, {
      method: 'PATCH',
      body: data ? JSON.stringify(data) : undefined,
    });
  }

  public delete<T = any>(endpoint: string) {
    return this.request<T>(endpoint, { method: 'DELETE' });
  }
}

export const apiClient = new ApiClient();
