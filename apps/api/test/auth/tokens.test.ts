import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { accountLink, createOneTimeToken, hashToken, INVITE_TTL_MS, PASSWORD_LINK_TTL_MS } from '../../src/auth/tokens.js';

describe('createOneTimeToken', () => {
  it('is 32 random bytes, kept only as its sha-256', () => {
    const { token, tokenHash } = createOneTimeToken();
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    expect(tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(hashToken(token)).toBe(tokenHash);
  });

  it('never repeats', () => {
    expect(createOneTimeToken().token).not.toBe(createOneTimeToken().token);
  });
});

describe('lifetimes', () => {
  it('gives invites 7 days and password links 24 hours', () => {
    expect(INVITE_TTL_MS).toBe(7 * 86_400_000);
    expect(PASSWORD_LINK_TTL_MS).toBe(86_400_000);
  });
});

describe('accountLink', () => {
  it('puts the token in the fragment, so no server logs it', () => {
    expect(accountLink('https://ct.example/', 'invite', 'abc')).toBe('https://ct.example/#invite=abc');
    expect(accountLink('http://localhost:5173', 'reset', 'xyz')).toBe('http://localhost:5173/#reset=xyz');
  });
});
