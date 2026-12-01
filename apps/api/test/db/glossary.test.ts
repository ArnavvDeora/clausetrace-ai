import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { upsertEntities } from '../../src/db/entities.js';
import { insertSegment } from '../../src/db/segments.js';
import { dedupeTerms, teamGlossary } from '../../src/db/glossary.js';

let pool: Pool;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
});
afterAll(async () => {
  await pool.end();
});

async function said(meetingId: string, n: number, value: string, type = 'SERVICE_NAME'): Promise<void> {
  await insertSegment(pool, {
    meetingId,
    externalId: `g-${value}-${n}`,
    speaker: 'A',
    text: value,
    isFinal: true,
    ts: '2026-11-30T10:00:00.000Z',
    seq: `${n}-0`,
  });
  await upsertEntities(pool, meetingId, [
    { type: type as 'SERVICE_NAME', canonicalValue: value, rawValue: value, confidence: 0.9, mentions: [{ segmentId: `g-${value}-${n}`, charStart: 0, charEnd: value.length }] },
  ]);
}

describe('teamGlossary', () => {
  it('puts the agenda first, then the team’s entities from earlier meetings', async () => {
    const orgId = await createOrg(pool, 'glossary-org');
    const earlier = await createMeeting(pool, { orgId, title: 'Earlier', severity: 'SEV-3' });
    await said(earlier, 1, 'checkout-svc');
    const other = await createMeeting(pool, { orgId, title: 'Other', severity: 'SEV-3' });
    await said(other, 2, 'checkout-svc');
    await said(other, 3, 'pgbouncer');
    const now = await createMeeting(pool, { orgId, title: 'Now', severity: 'SEV-3' });
    await said(now, 4, 'not-yet-said-here');

    const terms = await teamGlossary(pool, {
      orgId,
      excludeMeetingId: now,
      agenda: [{ text: 'Razorpay webhook', status: 'pending', segmentIds: [] }],
    });
    expect(terms).toEqual(['Razorpay webhook', 'checkout-svc', 'pgbouncer']);
  });

  it('leaves out numbers and long agenda sentences (I6: Deepgram refuses over 500 keyterm tokens)', async () => {
    const orgId = await createOrg(pool, 'glossary-numbers-org');
    const earlier = await createMeeting(pool, { orgId, title: 'Earlier', severity: 'SEV-3' });
    await said(earlier, 11, '60 seconds', 'QUANTITY');
    await said(earlier, 12, '502', 'HTTP_STATUS');
    await said(earlier, 13, 'Razorpay');
    const terms = await teamGlossary(pool, {
      orgId,
      agenda: [
        { text: 'Decide when we actually ship v2.4 to everyone', status: 'pending', segmentIds: [] },
        { text: 'Login bug', status: 'pending', segmentIds: [] },
      ],
    });
    expect(terms).toEqual(['Login bug', 'Razorpay']);
  });

  it('caps and dedupes', () => {
    expect(dedupeTerms(['Redis', 'redis', 'TTL', 'x'.repeat(80), 'JWT'], 2)).toEqual(['Redis', 'TTL']);
  });
});
