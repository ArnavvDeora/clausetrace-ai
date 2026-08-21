import { describe, it, expect } from 'vitest';
import { redact } from '../src/index.js';

/**
 * Generators, not fixtures. §6 requires that no *known secret shape* survives, which
 * is a property over a family of strings — a handful of examples would pass while
 * leaving whole shapes unhandled.
 */
const pick = (seed: number, alphabet: string, length: number): string =>
  Array.from(
    { length },
    (_, i) => alphabet[(seed * (i + 7) + i * 31) % alphabet.length] ?? 'x',
  ).join('');

const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

const GENERATORS: Array<{ kind: string; make: (seed: number) => string }> = [
  { kind: 'AWS_KEY', make: (s) => `AKIA${pick(s, UPPER, 16)}` },
  {
    kind: 'JWT',
    make: (s) => `eyJ${pick(s, B64, 20)}.eyJ${pick(s + 1, B64, 30)}.${pick(s + 2, B64, 43)}`,
  },
  { kind: 'BEARER_TOKEN', make: (s) => `Bearer ${pick(s, B64, 40)}` },
  {
    kind: 'PRIVATE_KEY',
    make: (s) =>
      `-----BEGIN RSA PRIVATE KEY-----\n${pick(s, B64, 64)}\n-----END RSA PRIVATE KEY-----`,
  },
  {
    kind: 'CONNECTION_STRING',
    make: (s) => `postgres://admin:${pick(s, B64, 12)}@db.internal:5432/orders`,
  },
  { kind: 'EMAIL', make: (s) => `${pick(s, B64, 8)}@example.com` },
  { kind: 'IP_ADDRESS', make: (s) => `${10}.${s % 256}.${(s * 7) % 256}.${(s * 13) % 256}` },
  { kind: 'CARD_NUMBER', make: (s) => `4${pick(s, '0123456789', 15)}` },
];

const CONTEXTS = [
  (secret: string) => `the key is ${secret} apparently`,
  (secret: string) => `${secret}`,
  (secret: string) => `paste:\n${secret}\nend of paste`,
  (secret: string) => `"token":"${secret}",`,
  (secret: string) => `see ${secret}.`,
];

describe('redact — no known secret shape survives', () => {
  for (const generator of GENERATORS) {
    it(`removes every generated ${generator.kind}`, () => {
      for (let seed = 1; seed <= 40; seed++) {
        const secret = generator.make(seed);
        for (const context of CONTEXTS) {
          const { clean } = redact(context(secret));
          expect(clean, `${generator.kind} seed ${seed} survived`).not.toContain(secret);
        }
      }
    });
  }
});

describe('redact', () => {
  it('leaves ordinary incident chatter untouched', () => {
    const text = 'checkout-api is throwing ERR_5011 and the pool in src/db/pool.ts is exhausted';
    expect(redact(text).clean).toBe(text);
  });

  it('reports the kinds it removed', () => {
    const { redactions } = redact('key AKIA1234567890ABCDEF and mail bob@example.com');
    const kinds = redactions.map((r) => r.kind).sort();
    expect(kinds).toEqual(['AWS_KEY', 'EMAIL']);
  });

  it('counts repeats of one kind rather than listing them', () => {
    const { redactions } = redact('a@example.com and b@example.com');
    expect(redactions).toEqual([{ kind: 'EMAIL', count: 2 }]);
  });

  it('marks where a secret was, so the transcript stays readable', () => {
    expect(redact('token AKIA1234567890ABCDEF here').clean).toBe('token [REDACTED:AWS_KEY] here');
  });

  it('never returns the secret in the redaction record', () => {
    const secret = 'AKIA1234567890ABCDEF';
    const { redactions } = redact(`key ${secret}`);
    expect(JSON.stringify(redactions)).not.toContain(secret);
  });

  it('handles text with no secrets and returns no redactions', () => {
    expect(redact('nothing to see').redactions).toEqual([]);
  });

  it('does not mistake a version number for an ip address', () => {
    expect(redact('rolled back to 2.14.3').clean).toBe('rolled back to 2.14.3');
  });
});
