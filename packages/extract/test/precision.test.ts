import { describe, it, expect } from 'vitest';
import { extractEntities } from '../src/index.js';

const values = (text: string, type: string): string[] =>
  extractEntities(text)
    .filter((e) => e.type === type)
    .map((e) => e.canonicalValue);

/**
 * Mining 14 post-mortems produced 103 "service names", 98 of which were ordinary
 * hyphenated English: real-time, third-party, read-only, best-selling, solar-systems.
 * Noise in doc_entities is worse than an empty arm — it flattens IDF and produces
 * false matches that look like real ones.
 */
describe('SERVICE_NAME precision', () => {
  const PROSE = [
    'real-time',
    'third-party',
    'read-only',
    'on-call',
    'high-availability',
    'follow-up',
    'best-selling',
    'solar-systems',
    'one-in-a-thousand-years',
    'kernel-level',
    'as-needed',
    'time-related',
    'scaled-out',
    'post-incident',
    'do-over',
    'self-signed',
    'two-factor',
    'race-car',
    // Survivors of the first attempt at this filter, which accepted a match on any
    // segment: these contain an infrastructure word without naming a service.
    'edge-case',
    'web-browsers',
    'cross-node',
    'broker-dealers',
    're-auth',
    'multi-region',
    'sub-service',
    'non-primary',
  ];

  for (const word of PROSE) {
    it(`does not treat "${word}" as a service`, () => {
      expect(values(`the ${word} system was affected`, 'SERVICE_NAME')).toEqual([]);
    });
  }

  const SERVICES = [
    'payment-svc',
    'checkout-api',
    'pg-primary',
    'auth-service',
    'orders-worker',
    'edge-proxy',
    'redis-cache',
    'kafka-broker',
    'search-index',
    'api-gateway',
  ];

  for (const service of SERVICES) {
    it(`recognises "${service}"`, () => {
      expect(values(`${service} was degraded`, 'SERVICE_NAME')).toEqual([service]);
    });
  }
});

/**
 * "…was slow/stopping. If we…" produced the path "slow/stopping.If": the pattern ran
 * across a sentence boundary and took the next word as an extension.
 */
describe('FILE_PATH precision', () => {
  it('does not take a sentence boundary as an extension', () => {
    expect(values('was slow/stopping. If we had known', 'FILE_PATH')).toEqual([]);
  });

  it('does not match requests/second. What follows', () => {
    expect(values('at 30 requests/second. What we saw next', 'FILE_PATH')).toEqual([]);
  });

  const PATHS = [
    'src/db/pool.ts',
    'app/models/user.rb',
    'cmd/server/main.go',
    'etc/nginx/nginx.conf',
    'config/database.yml',
    'lib/queue.py',
  ];

  for (const path of PATHS) {
    it(`recognises "${path}"`, () => {
      expect(values(`the change in ${path} did it`, 'FILE_PATH')).toEqual([path]);
    });
  }

  it('still ignores a bare sentence with a slash', () => {
    expect(values('roll forward / roll back decision', 'FILE_PATH')).toEqual([]);
  });
});
