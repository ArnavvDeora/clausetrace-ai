import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { signJwt, verifyJwt } from '../../src/auth/jwt.js';

const SECRET = 'a-test-secret-that-is-long-enough';
const ORG = '3f8a1c2e-0000-4000-8000-000000000010';

const now = () => Math.floor(Date.now() / 1000);

describe('signJwt', () => {
  it('produces three dot-separated parts', () => {
    expect(signJwt({ org: ORG, sub: 'priya' }, SECRET, 3600).split('.')).toHaveLength(3);
  });

  it('round-trips through verify', () => {
    const token = signJwt({ org: ORG, sub: 'priya' }, SECRET, 3600);
    const result = verifyJwt(token, SECRET);
    expect(result.ok && result.claims).toMatchObject({ org: ORG, sub: 'priya' });
  });

  it('carries an account’s claims: user id, role, token version and kind', () => {
    const sub = '3f8a1c2e-0000-4000-8000-0000000000aa';
    const token = signJwt({ org: ORG, sub, role: 'admin', tv: 3, kind: 'user' }, SECRET, 7 * 86_400);
    const result = verifyJwt(token, SECRET);
    expect(result.ok && result.claims).toMatchObject({ org: ORG, sub, role: 'admin', tv: 3, kind: 'user' });
  });
});

describe('verifyJwt', () => {
  it('rejects a token signed with a different secret', () => {
    const token = signJwt({ org: ORG, sub: 'priya' }, 'another-secret-entirely', 3600);
    expect(verifyJwt(token, SECRET)).toEqual({ ok: false, reason: 'bad_signature' });
  });

  it('rejects a tampered payload', () => {
    // The attack this exists to stop: swap the org claim, keep the signature, and
    // read another tenant's meeting.
    const token = signJwt({ org: ORG, sub: 'priya' }, SECRET, 3600);
    const [header, , signature] = token.split('.');
    const forged = Buffer.from(
      JSON.stringify({ org: '00000000-0000-4000-8000-00000000ffff', sub: 'priya' }),
    ).toString('base64url');

    expect(verifyJwt(`${header}.${forged}.${signature}`, SECRET)).toEqual({
      ok: false,
      reason: 'bad_signature',
    });
  });

  it('rejects an expired token', () => {
    const token = signJwt({ org: ORG, sub: 'priya' }, SECRET, -10);
    expect(verifyJwt(token, SECRET)).toEqual({ ok: false, reason: 'expired' });
  });

  it('rejects the alg:none forgery', () => {
    // The classic JWT hole: a token that says it needs no signature. Anything but
    // HS256 is refused before the signature is even considered.
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ org: ORG, exp: now() + 60 })).toString(
      'base64url',
    );

    expect(verifyJwt(`${header}.${payload}.`, SECRET)).toEqual({ ok: false, reason: 'bad_alg' });
  });

  it('rejects a token whose header claims a different algorithm', () => {
    const header = Buffer.from(JSON.stringify({ alg: 'HS512', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ org: ORG, exp: now() + 60 })).toString(
      'base64url',
    );
    const signature = createHmac('sha512', SECRET)
      .update(`${header}.${payload}`)
      .digest('base64url');

    expect(verifyJwt(`${header}.${payload}.${signature}`, SECRET)).toEqual({
      ok: false,
      reason: 'bad_alg',
    });
  });

  it('rejects a token with no org claim, which is the whole point of it', () => {
    const token = signJwt({ sub: 'priya' } as never, SECRET, 3600);
    expect(verifyJwt(token, SECRET)).toEqual({ ok: false, reason: 'no_org' });
  });

  it('rejects an org claim that is not a uuid', () => {
    const token = signJwt({ org: 'acme', sub: 'priya' }, SECRET, 3600);
    expect(verifyJwt(token, SECRET)).toEqual({ ok: false, reason: 'no_org' });
  });

  it('rejects malformed input rather than throwing', () => {
    for (const bad of ['', 'nonsense', 'a.b', 'a.b.c.d', 'a.b.c']) {
      expect(verifyJwt(bad, SECRET).ok).toBe(false);
    }
  });
});
