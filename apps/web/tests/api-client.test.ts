import { describe, it, expect, vi } from 'vitest';
import {
  API_BASE_URL, API_HEALTH_CHECK_ATTEMPTS, money, newKey, ApiError, api, resolveApiBase,
  setToken, setUnauthorizedHandler, waitForApi,
} from '../src/lib/api';

describe('API base URL', () => {
  it('uses the verified Render API in production when configuration is absent or local', () => {
    expect(resolveApiBase(undefined, 'production')).toBe('https://marketsphere-h4cf.onrender.com');
    expect(resolveApiBase('http://localhost:4000/', 'production')).toBe('https://marketsphere-h4cf.onrender.com');
  });

  it('preserves configured remote origins, strips trailing slashes, and keeps localhost for development', () => {
    expect(resolveApiBase('https://api.example.test///', 'production')).toBe('https://api.example.test');
    expect(resolveApiBase(undefined, 'development')).toBe('http://localhost:4000');
  });

  it('checks the API health endpoint and stops after a bounded number of failures', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('', { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.useFakeTimers();
    try {
      const waiting = waitForApi();
      const rejection = expect(waiting).rejects.toMatchObject({ code: 'NETWORK' });
      await vi.runAllTimersAsync();
      await rejection;
      expect(fetchMock).toHaveBeenCalledTimes(API_HEALTH_CHECK_ATTEMPTS);
      expect(fetchMock).toHaveBeenCalledWith(`${API_BASE_URL}/health`, expect.objectContaining({ method: 'GET' }));
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

describe('money formatting (display only, string based)', () => {
  it('groups thousands and keeps 2 decimals without using floats', () => {
    expect(money('4610.25')).toBe('4,610.25 INR');
    expect(money('1234567.5')).toBe('1,234,567.50 INR');
    expect(money('0')).toBe('0.00 INR');
    expect(money('-1500.1234')).toBe('-1,500.12 INR');
  });
  it('does not lose precision on huge values', () => {
    expect(money('9007199254740993.1')).toBe('9,007,199,254,740,993.10 INR');
  });
});

describe('idempotency keys', () => {
  it('are unique and long enough for the server (8 to 128 chars)', () => {
    const a = newKey(), b = newKey();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(8);
    expect(a.length).toBeLessThanOrEqual(128);
  });
});

describe('ApiError', () => {
  it('keeps status, code and request id for support', () => {
    const e = new ApiError(403, 'STEP_UP_REQUIRED', 'confirm', 'req-1');
    expect([e.status, e.code, e.requestId]).toEqual([403, 'STEP_UP_REQUIRED', 'req-1']);
  });
});

describe('expired session handling', () => {
  const reply = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status }));
  it('returns to login when an authenticated request gets 401', async () => {
    setToken('old-token');
    const handler = vi.fn(); setUnauthorizedHandler(handler);
    vi.stubGlobal('fetch', reply(401, { error: { code: 'UNAUTHORIZED', message: 'Invalid or expired token' } }));
    await expect(api('/accounts')).rejects.toMatchObject({ status: 401, code: 'SESSION_EXPIRED' });
    expect(handler).toHaveBeenCalledOnce();
    vi.unstubAllGlobals(); setUnauthorizedHandler(null);
  });
  it('keeps the normal error for a wrong password at login', async () => {
    setToken('old-token');
    const handler = vi.fn(); setUnauthorizedHandler(handler);
    vi.stubGlobal('fetch', reply(401, { error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' } }));
    await expect(api('/auth/login', { method: 'POST', body: {} })).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
    expect(handler).not.toHaveBeenCalled();
    vi.unstubAllGlobals(); setUnauthorizedHandler(null); setToken(null);
  });
  it('keeps the session and shows the password error when POST /auth/reauth returns 401', async () => {
    setToken('active-token');
    const handler = vi.fn(); setUnauthorizedHandler(handler);
    vi.stubGlobal('fetch', reply(401, { error: { code: 'UNAUTHENTICATED', message: 'Password incorrect', requestId: 'req-reauth' } }));
    await expect(api('/auth/reauth', { method: 'POST', body: { password: 'wrong' } }))
      .rejects.toMatchObject({ status: 401, code: 'UNAUTHENTICATED', message: 'Password incorrect', requestId: 'req-reauth' });
    expect(handler).not.toHaveBeenCalled();

    // Protected API calls still carry the preserved session and expire normally on 401.
    const fetchMock = reply(401, { error: { code: 'UNAUTHENTICATED', message: 'Invalid or expired token' } });
    vi.stubGlobal('fetch', fetchMock);
    await expect(api('/accounts')).rejects.toMatchObject({ status: 401, code: 'SESSION_EXPIRED' });
    expect(fetchMock).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer active-token' }),
    }));
    expect(handler).toHaveBeenCalledOnce();
    vi.unstubAllGlobals(); setUnauthorizedHandler(null); setToken(null);
  });
  it('does not trigger SESSION_EXPIRED if POST /auth/logout-all returns 401', async () => {
    setToken('expired-token');
    const handler = vi.fn(); setUnauthorizedHandler(handler);
    vi.stubGlobal('fetch', reply(401, { error: { code: 'UNAUTHENTICATED', message: 'Invalid or expired token' } }));
    await expect(api('/auth/logout-all', { method: 'POST' })).rejects.toMatchObject({ status: 401, code: 'UNAUTHENTICATED' });
    expect(handler).not.toHaveBeenCalled();
    vi.unstubAllGlobals(); setUnauthorizedHandler(null); setToken(null);
  });
});
