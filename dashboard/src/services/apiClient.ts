/// <reference types="vite/client" />
function normalizeApiBase(raw: string): string {
  const clean = (raw || '').trim().replace(/\/+$/, '');
  if (!clean) return '';
  return clean.endsWith('/api') ? clean : `${clean}/api`;
}

const RESOLVED_API_URL = normalizeApiBase(
  import.meta.env.VITE_API_BASE_URL || import.meta.env.VITE_BACKEND_URL || ''
);
if (import.meta.env.PROD && !RESOLVED_API_URL && typeof console !== 'undefined') {
  console.warn('[VCamp] VITE_API_BASE_URL is not configured; defaulting API calls to relative /api.');
}
const API_BASE_URL =
  RESOLVED_API_URL || (import.meta.env.PROD ? '/api' : 'http://localhost:8000/api');

class DashboardApiClient {
  private token: string | null = null;

  constructor() {
    this.token = localStorage.getItem('vcamp_dashboard_token');
  }

  public getBaseUrl(): string {
    return API_BASE_URL;
  }

  public setToken(token: string | null) {
    this.token = token;
    if (token) {
      localStorage.setItem('vcamp_dashboard_token', token);
    } else {
      localStorage.removeItem('vcamp_dashboard_token');
    }
  }

  public getToken(): string | null {
    if (!this.token) {
      this.token = localStorage.getItem('vcamp_dashboard_token');
    }
    return this.token;
  }

  public async request<T = any>(endpoint: string, options: RequestInit = {}): Promise<T> {
    const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
    const headers: Record<string, string> = {
      ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
      ...(options.headers as Record<string, string> || {}),
    };

    const token = this.getToken();
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const url = `${API_BASE_URL}${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`;
    let response: Response;
    try {
      response = await fetch(url, {
        ...options,
        headers,
      });
    } catch {
      throw new Error('Unable to reach the VCamp backend server. Please check your network connection.');
    }

    if (response.status === 401) {
      this.setToken(null);
      window.dispatchEvent(new CustomEvent('vcamp:dashboard-unauthorized'));
    }

    if (response.status === 429) {
      const retryAfter = response.headers.get('Retry-After');
      let detail = '';
      try {
        const d = await response.json();
        detail = d.detail || '';
      } catch {}
      throw new Error(
        detail || `Rate limit exceeded. Please wait ${retryAfter ? `${retryAfter}s` : 'a moment'} before retrying.`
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

  public upload<T = any>(endpoint: string, formData: FormData) {
    return this.request<T>(endpoint, {
      method: 'POST',
      body: formData,
    });
  }

  public delete<T = any>(endpoint: string) {
    return this.request<T>(endpoint, { method: 'DELETE' });
  }

  public async uploadFile(endpoint: string, file: File): Promise<any> {
    const formData = new FormData();
    formData.append('file', file);

    const token = this.getToken();
    const headers: Record<string, string> = {};
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const url = `${API_BASE_URL}${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`;
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers,
        body: formData,
      });
    } catch {
      throw new Error('Unable to reach the VCamp backend server. Please check your network connection.');
    }

    if (response.status === 401) {
      this.setToken(null);
      window.dispatchEvent(new CustomEvent('vcamp:dashboard-unauthorized'));
    }

    if (response.status === 429) {
      const retryAfter = response.headers.get('Retry-After');
      const err = await response.json().catch(() => ({ detail: '' }));
      throw new Error(
        err.detail || `Rate limit exceeded. Please wait ${retryAfter ? `${retryAfter}s` : 'a moment'} before retrying.`
      );
    }

    if (!response.ok) {
      const err = await response.json().catch(() => ({ detail: 'Upload failed' }));
      throw new Error(err.detail || 'Upload failed');
    }

    return response.json();
  }
}

export const apiClient = new DashboardApiClient();
