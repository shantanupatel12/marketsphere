// Tiny API client. The access token lives in memory plus sessionStorage (cleared when the tab closes).
const BASE = process.env.NEXT_PUBLIC_API_BASE_URL || 'http://localhost:4000';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public requestId?: string) { super(message); }
}

let token: string | null = null;
export const setToken = (t: string | null) => {
  token = t;
  try { t ? sessionStorage.setItem('fc_token', t) : sessionStorage.removeItem('fc_token'); } catch { /* storage blocked */ }
};
export const loadToken = () => { try { token = sessionStorage.getItem('fc_token'); } catch { token = null; } return token; };

// Called when an authenticated request gets 401 (expired or revoked token), so the app can return to the login screen.
let onUnauthorized: (() => void) | null = null;
export const setUnauthorizedHandler = (fn: (() => void) | null) => { onUnauthorized = fn; };

export const newKey = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`);

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown; key?: string; reauth?: string } = {}): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (opts.key) headers['Idempotency-Key'] = opts.key;
  if (opts.reauth) headers['X-Reauth-Token'] = opts.reauth;
  let res: Response;
  try {
    res = await fetch(`${BASE}/api/v1${path}`, { method: opts.method || 'GET', headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Cannot reach the server. A free-tier server may be waking up (up to ~50s). Try again.');
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (
    res.status === 401 &&
    token &&
    !path.startsWith('/auth/login') &&
    !path.startsWith('/auth/register') &&
    !path.startsWith('/auth/mfa') &&
    !path.startsWith('/auth/reauth') &&
    !path.startsWith('/auth/logout-all')
  ) {
    setToken(null);
    onUnauthorized?.();
    throw new ApiError(401, 'SESSION_EXPIRED', 'Your session expired. Please sign in again.');
  }
  if (!res.ok) throw new ApiError(res.status, data?.error?.code || 'ERROR', data?.error?.message || `Request failed (${res.status})`, data?.error?.requestId);
  return data as T;
}

// Money is a decimal string end to end. This only formats for display; it never does arithmetic.
export const money = (v: string | number, cur = 'INR') => {
  const [i, f = ''] = String(v).split('.');
  const neg = i.startsWith('-');
  const digits = (neg ? i.slice(1) : i).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}${digits}.${(f + '00').slice(0, 2)} ${cur}`;
};
