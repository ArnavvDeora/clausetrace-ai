import { describe, it, expect } from 'vitest';
import { applyAliases, combinedMatcher, compileSoundsLike, repair, repairAliases } from '../src/index.js';

const DICTIONARY = ['payment-svc', 'checkout-api', 'pgbouncer', 'kubernetes', 'ERR_5011'];

describe('repair', () => {
  it('corrects a near-miss against the dictionary', () => {
    expect(repair('payment svc is down', DICTIONARY)).toContain('payment-svc');
  });

  it('corrects a single-character transcription error', () => {
    expect(repair('pgbouncer is saturated', DICTIONARY)).toContain('pgbouncer');
    expect(repair('pgbounser is saturated', DICTIONARY)).toContain('pgbouncer');
  });

  it('leaves an exact match alone', () => {
    expect(repair('checkout-api returned ERR_5011', DICTIONARY)).toBe(
      'checkout-api returned ERR_5011',
    );
  });

  it('leaves ordinary words alone, even short ones', () => {
    // A repairer that reached for the nearest term would mangle prose.
    expect(repair('the site is down and slow', DICTIONARY)).toBe('the site is down and slow');
  });

  it('does not correct a word that is merely short', () => {
    expect(repair('a b c', DICTIONARY)).toBe('a b c');
  });

  it('is case-insensitive when matching but keeps the dictionary spelling', () => {
    expect(repair('PGBOUNCER died', DICTIONARY)).toContain('pgbouncer');
  });

  it('preserves surrounding punctuation', () => {
    expect(repair('is pgbounser, then?', DICTIONARY)).toBe('is pgbouncer, then?');
  });

  it('returns the text unchanged when the dictionary is empty', () => {
    expect(repair('pgbounser is saturated', [])).toBe('pgbounser is saturated');
  });
});

describe('repairAliases (CT-04: terms Deepgram mishears)', () => {
  const cases: Array<[string, string, string]> = [
    ['tv medium', 'Are we deploying on the TV medium?', 't3.medium'],
    ['tee three medium', 'keep the tee three medium', 't3.medium'],
    ['t three medium', 'the t three medium is fine', 't3.medium'],
    ['t t l', 'a sixty second t t l on the cart', 'TTL'],
    ['tee tee el', 'set the tee tee el', 'TTL'],
    ['engine x', 'I think engine x is timing out', 'Nginx'],
    ['jay double you tee', 'the jay double you tee expiry', 'JWT'],
    ['j w t', 'the j w t expiry is 300 seconds', 'JWT'],
    ['razor pay', 'the razor pay webhook keeps failing', 'Razorpay'],
    ['post gress', 'the post gress query', 'Postgres'],
    ['postgre', 'we stay on postgre', 'Postgres'],
    ['mongo db', 'move to mongo db', 'MongoDB'],
    ['p ninety five', 'the p ninety five latency', 'p95'],
    ['detail after a duration', 'A sixty second detail on the card', 'TTL'],
  ];
  for (const [name, input, expected] of cases) {
    it(`turns "${name}" into ${expected}`, () => {
      expect(repairAliases(input)).toContain(expected);
      // The same through the full repair, with or without a dictionary.
      expect(repair(input, [])).toContain(expected);
    });
  }

  it('turns "cash" into "cache" next to an infra word', () => {
    expect(repairAliases('Should we also put Redis in front of it? Cash the card?')).toBe(
      'Should we also put Redis in front of it? Cache the card?',
    );
    expect(repairAliases('the Redis cash hit rate is low')).toBe('the Redis cache hit rate is low');
    // Payments talk: 'hit' and 'miss' alone are not infra words (final review M3).
    expect(repairAliases('Did the cash payment hit the account?')).toBe('Did the cash payment hit the account?');
    expect(repairAliases('we miss the cash on delivery orders')).toBe('we miss the cash on delivery orders');
    expect(repairAliases('invalidate the cash')).toBe('invalidate the cache');
  });

  it('leaves "cash" alone in a money sentence', () => {
    expect(repairAliases('customers pay cash on delivery')).toBe('customers pay cash on delivery');
  });

  it('leaves ordinary words alone', () => {
    const text = 'I watch TV at medium volume; the details are in the post. Postgres stays.';
    expect(repairAliases(text)).toBe(text);
    expect(repairAliases('more detail on the card')).toBe('more detail on the card');
  });
});

describe('team sounds-like rules', () => {
  const rules = compileSoundsLike([
    { term: 'cart', soundsLike: ['card'] },
    { term: 'Razorpay', soundsLike: ['razor pay', 'razer pay'] },
    { term: 'C++', soundsLike: ['see plus plus'] },
    { term: 'Falcon v2', soundsLike: ['falcon', 'falcon vee two'] },
  ]);

  it('repairs a team spelling to its term, any case, across spaces and hyphens', () => {
    expect(applyAliases('the CARD total and the razer-pay webhook', rules)).toBe('the cart total and the Razorpay webhook');
  });

  it('only matches whole words', () => {
    expect(applyAliases('a cardboard box and a postcard', rules)).toBe('a cardboard box and a postcard');
  });

  it('prefers the longest spelling, and never repairs a term it has just written', () => {
    expect(applyAliases('ship falcon vee two today', rules)).toBe('ship Falcon v2 today');
    expect(applyAliases('falcon', rules)).toBe('Falcon v2');
  });

  it('treats a spelling as text, never as a pattern', () => {
    const tricky = compileSoundsLike([{ term: 'a.b', soundsLike: ['x.y (z)'] }]);
    expect(applyAliases('x.y (z) and xzy (z)', tricky)).toBe('a.b and xzy (z)');
    expect(applyAliases('see plus plus', rules)).toBe('C++');
  });

  it('never expands $ in a term', () => {
    const money = compileSoundsLike([{ term: '$HOME', soundsLike: ['dollar home'] }]);
    expect(applyAliases('cd dollar home', money)).toBe('cd $HOME');
  });

  it('drops spellings too short or with no letters', () => {
    expect(compileSoundsLike([{ term: 'TTL', soundsLike: ['tl', '60', 'tee tee el'] }])).toHaveLength(1);
  });

  it('runs after the built-in aliases and before the dictionary', () => {
    expect(repair('tv medium on the card page', ['t3.medium'], rules)).toBe('t3.medium on the cart page');
    expect(repair('tv medium on the card page', ['t3.medium'])).toBe('t3.medium on the card page');
  });

  it('compiles a hyphen-run spelling safely and stays fast on long hyphen lines', () => {
    const run = compileSoundsLike([{ term: 'AB', soundsLike: ['a - - - - - - - - b', 'x'.repeat(61)] }]);
    expect(run).toHaveLength(1);
    expect(applyAliases('a-b and a - b', run)).toBe('AB and AB');
    const line = '- '.repeat(500) + '-'.repeat(1000);
    const start = performance.now();
    applyAliases(line, run);
    applyAliases(`a${'-'.repeat(60)}c`, run);
    expect(performance.now() - start).toBeLessThan(100);
  });

  it('matches across several separators', () => {
    expect(applyAliases('the razer -  pay hook', rules)).toBe('the Razorpay hook');
  });

  it('builds the combined matcher once per rule set and reuses it', () => {
    const set = compileSoundsLike([{ term: 'Razorpay', soundsLike: ['razer pay', 'raser pay'] }]);
    const first = combinedMatcher(set);
    expect(applyAliases('the razer pay and raser pay', set)).toBe('the Razorpay and Razorpay');
    expect(applyAliases('razer pay again', set)).toBe('Razorpay again');
    expect(combinedMatcher(set)).toBe(first);
    expect(combinedMatcher(compileSoundsLike([{ term: 'Razorpay', soundsLike: ['razer pay'] }]))).not.toBe(first);
  });

  it('keeps a Devanagari spelling and applies it', () => {
    const r = compileSoundsLike([{ term: 'Razorpay', soundsLike: ['रेजर पे'] }]);
    expect(r).toHaveLength(1);
    expect(applyAliases('हम रेजर पे use', r)).toBe('हम Razorpay use');
  });

  describe('hyphenated dictionary terms are text, never patterns', () => {
    it('repairs a term with regex characters without throwing', () => {
      expect(() => repair('use the C++ sdk', ['C++-sdk'])).not.toThrow();
      expect(repair('use the C++ sdk', ['C++-sdk'])).toBe('use the C++-sdk');
    });

    it('stays fast on a catastrophic-backtracking term', () => {
      const line = 'a'.repeat(29);
      const start = performance.now();
      repair(line, ['(a+)+-zzzz']);
      expect(performance.now() - start).toBeLessThan(100);
    });

    it('inserts a term containing $& literally', () => {
      expect(repair('the pay svc-x here', ['pay-$&-svc'])).toBe('the pay svc-x here');
      expect(repair('the pay $& svc here', ['pay-$&-svc'])).toBe('the pay-$&-svc here');
    });
  });
});
