import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { extractEntities, canonicalise } from '../src/index.js';

const found = (text: string): string[] =>
  extractEntities(text).map((e) => `${e.type}:${e.canonicalValue}`);
const of = (text: string, type: string): string[] =>
  extractEntities(text)
    .filter((e) => e.type === type)
    .map((e) => e.canonicalValue);

/** The Call 1 script lines, as in docs/partner-testing-guide.txt section 6. */
const SCRIPT = [
  'So basically users get logged out after five minutes. I checked, and the JWT expiry is set to 300 seconds. Someone put 300 instead of 3600 in the auth config.',
  "And we don't even have refresh tokens, so when it expires they just get kicked to the login screen.",
  "Let's decide: access tokens expire in one hour, and we add refresh tokens that last thirty days.",
  'Yeah, so the p95 latency on the checkout API is around 1.8 seconds. It should be under 500 milliseconds. Most of the time goes into the Postgres query that loads the cart.',
  'Do we have an index on user_id?',
  'just add a composite index on user_id and created_at. That should fix most of it.',
  'Should we also put Redis in front of it? Cache the cart?',
  'A sixty-second TTL on the cart would be fine, I think.',
  'Haan, theek hai. Main kal tak index add kar dunga aur Redis cache ka TTL sixty seconds rakh dunga.',
  'someone asked whether we should move off Postgres to MongoDB, because "Mongo is faster".',
  'Are we deploying v2.4 on the t3.medium, or do we need a bigger EC2 instance?',
  'the Razorpay webhook keeps failing with a 502 on staging. I think Nginx is timing out after thirty seconds.',
  'I saw that in Sentry. I can bump the proxy timeout to sixty seconds.',
  'And open an issue for the 502, please.',
  'CPU is at like twenty percent. The t3.medium is fine.',
  'do we use GitHub Actions to deploy straight to production, or do we keep the manual approval step?',
  "let's decide: v2.4 goes out on Monday the 14th of December.",
];

const EXPECTED = [
  'TECH:JWT',
  'TECH:refresh token',
  'QUANTITY:300 seconds',
  'QUANTITY:3600',
  'METRIC:p95',
  'QUANTITY:1.8 seconds',
  'QUANTITY:500 ms',
  'TECH:Postgres',
  'IDENTIFIER:user_id',
  'IDENTIFIER:created_at',
  'TECH:Redis',
  'METRIC:TTL',
  'TECH:MongoDB',
  'INSTANCE:t3.medium',
  'TECH:EC2',
  'TECH:Razorpay',
  'HTTP_STATUS:502',
  'TECH:Nginx',
  'TECH:Sentry',
  'TECH:GitHub Actions',
  'VERSION:v2.4',
  'METRIC:latency',
  'QUANTITY:60 seconds',
  'QUANTITY:1 hour',
  'QUANTITY:30 days',
];

describe('Call 1 tag bar checklist', () => {
  const all = new Set(SCRIPT.flatMap(found));
  for (const e of EXPECTED) {
    it(`finds ${e}`, () => expect(all).toContain(e));
  }

  it('also holds for the script text in the testing guide, when it is available', () => {
    const path = new URL('../../../docs/partner-testing-guide.txt', import.meta.url);
    if (!existsSync(path)) {
      // Embedded lines above are the source of truth; the guide is only an extra check.
      if (process.env.CT_REQUIRE_GUIDE) throw new Error('docs/partner-testing-guide.txt expected but missing');
      return;
    }
    const guide = readFileSync(path, 'utf8');
    const from = guide.indexOf('==== CALL 1');
    const to = guide.indexOf('==== CHECK AFTER CALL 1');
    const script = guide.slice(from, to);
    // Entities are extracted per line, as the live pipeline does.
    const got = new Set(
      script
        .split(/\n\s*\n/)
        .map((para) => para.replace(/\s+/g, ' ').replace(/^[A-Z]+:\s*/, ''))
        .flatMap(found),
    );
    for (const e of EXPECTED) expect(got, e).toContain(e);
  });
});

describe('new entity types', () => {
  it('INSTANCE: AWS instance types', () => {
    expect(of('run it on a t3.medium or an m7i-flex.large', 'INSTANCE')).toEqual([
      't3.medium',
      'm7i-flex.large',
    ]);
    expect(of('the t3 medium box', 'INSTANCE')).toEqual(['t3.medium']);
  });

  it('VERSION', () => {
    expect(of('ship v2.4 then 2.4.1', 'VERSION')).toEqual(['v2.4', '2.4.1']);
    expect(of('the address 10.0.0.1 is down', 'VERSION')).toEqual([]);
  });

  it('HTTP_STATUS only when said as a status', () => {
    expect(of('it returned a 502 on staging', 'HTTP_STATUS')).toEqual(['502']);
    expect(of('the API keeps returning a 404.', 'HTTP_STATUS')).toEqual(['404']);
    expect(of('a 502 error from the gateway', 'HTTP_STATUS')).toEqual(['502']);
    expect(of('status 503', 'HTTP_STATUS')).toEqual(['503']);
    expect(of('under 500 milliseconds', 'HTTP_STATUS')).toEqual([]);
    expect(of('a 500 ms budget', 'HTTP_STATUS')).toEqual([]);
    expect(of('we have 502 people', 'HTTP_STATUS')).toEqual([]);
  });

  it('METRIC', () => {
    expect(of('p50, P95 and p99 are fine; QPS and rps too', 'METRIC')).toEqual([
      'p50',
      'p95',
      'p99',
      'QPS',
      'RPS',
    ]);
  });

  it('QUANTITY: numerals and spelled numbers reach the same value', () => {
    expect(canonicalise('QUANTITY', 'sixty-second')).toBe('60 seconds');
    expect(of('cache TTL is 60 seconds', 'QUANTITY')).toEqual(['60 seconds']);
    expect(of('cache TTL is sixty seconds', 'QUANTITY')).toEqual(['60 seconds']);
    expect(of('uses 2 GB and 85%', 'QUANTITY')).toEqual(['2 GB', '85%']);
    expect(of('latency went from 120 ms to 40 ms', 'QUANTITY')).toEqual(['120 ms', '40 ms']);
  });

  it('QUANTITY: bare 300 / 3600 only next to expiry words', () => {
    expect(of('token expiry is 3600', 'QUANTITY')).toEqual(['3600']);
    expect(of('we sold 300 shirts', 'QUANTITY')).toEqual([]);
  });

  it('IDENTIFIER: snake_case and camelCase', () => {
    expect(of('filter on user_id then getUserName()', 'IDENTIFIER')).toEqual([
      'user_id',
      'getUserName',
    ]);
    expect(of('my iPhone and eBay', 'IDENTIFIER')).toEqual([]);
  });

  it('TECH: aliases and canonical names', () => {
    expect(of('postgres, mongo db, engine x, github actions', 'TECH')).toEqual([
      'Postgres',
      'MongoDB',
      'Nginx',
      'GitHub Actions',
    ]);
  });

  it('keeps an infra-style service name as a service, not tech', () => {
    expect(found('redis-cache was degraded')).toEqual(['SERVICE_NAME:redis-cache']);
  });
});

describe('ordinary sentences produce no chips', () => {
  const SENTENCES = [
    'Okay, hi, can everyone hear me? Cool.',
    'See you in 5 minutes, I am grabbing a coffee.',
    'We waited five minutes and then two hours for lunch.',
    'About twenty percent of the team is on holiday.',
    'I have a 400 line essay and a 500 dollar budget.',
    'The latest version of the plan is on the shared drive.',
    'Please send the report by Monday the 14th of December.',
    'The senior engineer joined a month ago and likes real-time chat.',
    'We sold 300 shirts and 3600 stickers last year.',
    'The node was far away and the guard was on duty.',
    'Thanks, everyone, that was a good meeting.',
    'I scored a 450 on the exam.',
    'We expect a 500.',
    'I got the 500 from the vendor.',
    'I have no memory of this, it was three days ago.',
    'Wait a few seconds, we have 300 users.',
  ];
  for (const s of SENTENCES) {
    it(`"${s.slice(0, 40)}"`, () => expect(found(s)).toEqual([]));
  }
});
