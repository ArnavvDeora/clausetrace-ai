import { describe, it, expect } from 'vitest';
import { createLinker } from '../src/bot/links.js';

const DAY = 86_400_000;

function minting(expiresInDays: number) {
  const calls = { n: 0 };
  const mint = async () => {
    calls.n += 1;
    return { token: `tok${calls.n}`, expiresAt: new Date(now + expiresInDays * DAY).toISOString() };
  };
  return { calls, mint };
}
let now = Date.parse('2026-10-17T12:00:00Z');

describe('dashboard links', () => {
  it('carries the token in the fragment, so no server ever logs it', async () => {
    const { mint } = minting(30);
    const link = createLinker({ webUrl: 'https://ct.example', mint, now: () => now });
    expect(await link('m1')).toBe('https://ct.example/?meeting=m1#t=tok1');
    expect(await link(null)).toBe('https://ct.example/#t=tok1');
  });

  it('reuses a token until a week before it expires', async () => {
    const { calls, mint } = minting(30);
    const link = createLinker({ webUrl: 'https://ct.example', mint, now: () => now });
    await link('m1');
    await link('m2');
    expect(calls.n).toBe(1);

    now += 24 * DAY;
    expect(await link('m3')).toBe('https://ct.example/?meeting=m3#t=tok2');
    expect(calls.n).toBe(2);
  });

  it('posts the bare link when no token can be had, and tries again next time', async () => {
    let calls = 0;
    const link = createLinker({
      webUrl: 'http://localhost:5173',
      mint: async () => {
        calls += 1;
        return null;
      },
      now: () => now,
    });
    expect(await link('m1')).toBe('http://localhost:5173/?meeting=m1');
    expect(await link(null)).toBe('http://localhost:5173/');
    expect(calls).toBe(2);
  });
});
