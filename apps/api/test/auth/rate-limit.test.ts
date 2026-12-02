import { describe, it, expect } from 'vitest';
import { createRateLimiter, LOGIN_LIMIT, LOGIN_WINDOW_MS } from '../../src/auth/rate-limit.js';

describe('createRateLimiter', () => {
  it('allows `limit` hits per key per window, then refuses until the window moves on', () => {
    let t = 0;
    const limiter = createRateLimiter({ limit: 5, windowMs: 60_000, now: () => t });
    for (let i = 0; i < 5; i += 1) expect(limiter.hit('1.2.3.4|a@b.c')).toBe(true);
    expect(limiter.hit('1.2.3.4|a@b.c')).toBe(false);
    expect(limiter.hit('1.2.3.4|other@b.c')).toBe(true);
    t += 60_000;
    expect(limiter.hit('1.2.3.4|a@b.c')).toBe(true);
  });

  it('uses the spec’s numbers for login: 5 a minute', () => {
    expect(LOGIN_LIMIT).toBe(5);
    expect(LOGIN_WINDOW_MS).toBe(60_000);
  });
});
