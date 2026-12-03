import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { authToken, setToken, tokenKind } from '../src/auth.js';
import type { Me } from '../src/accountsApi.js';
import { applySignIn, initSession, permission, signOut, useSession } from '../src/session.js';
import { json, stubApi } from './stubApi.js';

const API = 'http://api';
const fakeToken = (claims: object): string =>
  `h.${btoa(JSON.stringify(claims)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')}.s`;
const ME: Me = {
  user: { id: 'u1', email: 'priya@acme.dev', name: 'Priya' },
  team: { id: 'o1', name: 'Acme' },
  role: 'admin',
  aliases: ['P'],
};

beforeEach(() => {
  localStorage.clear();
  setToken(null);
  useSession.setState({ status: 'open', apiUrl: '', notice: null, user: null, team: null, role: null, aliases: [], members: null });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('tokens', () => {
  it('tells an account session from a legacy link', () => {
    setToken(fakeToken({ org: 'o1', kind: 'user' }));
    expect(tokenKind()).toBe('user');
    setToken(fakeToken({ org: 'o1', sub: 'link', role: 'viewer' }));
    expect(tokenKind()).toBe('link');
    setToken(null);
    expect(tokenKind()).toBeNull();
    expect(localStorage.getItem('clausetrace.token')).toBeNull();
  });
});

describe('initSession', () => {
  it('loads the account behind a stored session token', async () => {
    setToken(fakeToken({ org: 'o1', kind: 'user' }));
    stubApi({ 'GET /api/auth/me': () => json(ME) });
    await initSession(API);
    expect(useSession.getState()).toMatchObject({ status: 'user', apiUrl: API, role: 'admin', team: { name: 'Acme' }, aliases: ['P'] });
  });

  it('signs out and forgets a token the api no longer accepts', async () => {
    setToken(fakeToken({ org: 'o1', kind: 'user' }));
    stubApi({ 'GET /api/auth/me': () => json({ error: 'unauthorized' }, 401) });
    await initSession(API);
    expect(useSession.getState().status).toBe('signedOut');
    expect(authToken()).toBeNull();
  });

  it('keeps the token when the api is only briefly unavailable', async () => {
    const token = fakeToken({ org: 'o1', kind: 'user' });
    setToken(token);
    stubApi({ 'GET /api/auth/me': () => json({ error: 'auth_unavailable' }, 503) });
    await initSession(API);
    expect(useSession.getState().status).toBe('signedOut');
    expect(useSession.getState().notice).toMatch(/try again/i);
    expect(authToken()).toBe(token);
  });

  it('treats a legacy dashboard link as a link session', async () => {
    setToken(fakeToken({ org: 'o1', sub: 'link', role: 'viewer' }));
    await initSession(API);
    expect(useSession.getState().status).toBe('link');
  });

  it('asks for sign-in with no token when accounts are on, and stays open when they are off', async () => {
    stubApi({ 'GET /api/auth/status': () => json({ accounts: true }) });
    await initSession(API);
    expect(useSession.getState().status).toBe('signedOut');
    stubApi({ 'GET /api/auth/status': () => json({ accounts: false }) });
    await initSession(API);
    expect(useSession.getState().status).toBe('open');
  });
});

describe('applySignIn / signOut', () => {
  it('keeps the token on sign-in and drops it on sign-out, with the reason', () => {
    applySignIn({ ...ME, role: 'member', token: 't-1' });
    expect(authToken()).toBe('t-1');
    expect(useSession.getState()).toMatchObject({ status: 'user', role: 'member' });
    signOut('Your session has ended. Sign in again.');
    expect(authToken()).toBeNull();
    expect(useSession.getState()).toMatchObject({
      status: 'signedOut',
      user: null,
      role: null,
      notice: 'Your session has ended. Sign in again.',
    });
  });
});

describe('permission', () => {
  it('allows everything outside a signed-in account: the api still decides', () => {
    expect(permission('open', null, 'owner').allowed).toBe(true);
    expect(permission('loading', null, 'admin').allowed).toBe(true);
  });

  it('treats a legacy link as a Member', () => {
    expect(permission('link', null, 'member').allowed).toBe(true);
    expect(permission('link', null, 'admin')).toEqual({ allowed: false, reason: "Your role (Member) can't do this. Ask an Admin." });
  });

  it('follows the role matrix for an account', () => {
    expect(permission('user', 'viewer', 'member')).toEqual({ allowed: false, reason: "Your role (Viewer) can't do this. Ask an Admin." });
    expect(permission('user', 'admin', 'admin').allowed).toBe(true);
    expect(permission('user', 'admin', 'owner').allowed).toBe(false);
  });
});
