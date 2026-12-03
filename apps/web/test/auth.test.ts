import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { apiFetch, authToken, captureToken, orgFromToken, UNAUTHORISED } from '../src/auth.js';

/** A token's payload is all the dashboard reads; the api checks the signature. */
const token = (claims: object): string =>
  `h.${btoa(JSON.stringify(claims)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')}.s`;

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the link token', () => {
  it('is taken from the fragment, kept, and wiped from the address bar', () => {
    const t = token({ org: 'org-1' });
    window.history.pushState({}, '', `/?meeting=m1#t=${t}`);

    captureToken();

    expect(authToken()).toBe(t);
    expect(window.location.hash).toBe('');
    expect(window.location.search).toBe('?meeting=m1');
  });

  it('does not replace an account session; the fragment is still scrubbed', () => {
    const account = token({ org: 'org-1', sub: 'u1', kind: 'user' });
    localStorage.setItem('clausetrace.token', account);
    window.history.pushState({}, '', `/?meeting=m1#t=${token({ org: 'org-2', role: 'viewer' })}`);

    captureToken();

    expect(authToken()).toBe(account);
    expect(localStorage.getItem('clausetrace.token')).toBe(account);
    expect(window.location.hash).toBe('');
    expect(window.location.search).toBe('?meeting=m1');
  });

  it('still replaces another link, and takes the link when there is no session', () => {
    localStorage.setItem('clausetrace.token', token({ org: 'org-1', role: 'viewer' }));
    const fresh = token({ org: 'org-2', role: 'viewer' });
    window.history.pushState({}, '', `/#t=${fresh}`);
    captureToken();
    expect(authToken()).toBe(fresh);
  });

  it('survives a reload with no fragment', () => {
    window.history.pushState({}, '', `/#t=${token({ org: 'org-1' })}`);
    captureToken();
    window.history.pushState({}, '', '/');
    captureToken();
    expect(authToken()).not.toBeNull();
  });

  it('names the team, so a link needs no ?org=', () => {
    window.history.pushState({}, '', `/#t=${token({ org: 'org-1', role: 'viewer' })}`);
    captureToken();
    expect(orgFromToken()).toBe('org-1');
  });

  it('is absent in development, and nothing breaks', () => {
    window.history.pushState({}, '', '/');
    captureToken();
    expect(authToken()).toBeNull();
    expect(orgFromToken()).toBeNull();
  });
});

describe('apiFetch', () => {
  it('sends the token as a bearer header, alongside the caller’s headers', async () => {
    window.history.pushState({}, '', `/#t=${token({ org: 'o' })}`);
    captureToken();
    const spy = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', spy);

    await apiFetch('/api/ask', { method: 'POST', headers: { 'content-type': 'application/json' } });

    const init = (spy.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.headers).toMatchObject({
      'content-type': 'application/json',
      authorization: `Bearer ${authToken()}`,
    });
  });

  it('announces a refused token, so the page can say the link expired', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));
    const heard = vi.fn();
    window.addEventListener(UNAUTHORISED, heard);

    const res = await apiFetch('/api/meetings');

    expect(res.status).toBe(401);
    expect(heard).toHaveBeenCalledOnce();
    window.removeEventListener(UNAUTHORISED, heard);
  });
});
