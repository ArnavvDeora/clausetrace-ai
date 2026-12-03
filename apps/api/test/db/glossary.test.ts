import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { upsertEntities } from '../../src/db/entities.js';
import { insertSegment } from '../../src/db/segments.js';
import { attachedDocumentTerms, dedupeTerms, meetingKeyterms, teamGlossary } from '../../src/db/glossary.js';
import { addTerm, suggestTerms } from '../../src/db/glossary-terms.js';
import { storeDocument } from '../../src/db/documents.js';
import { attachDocument } from '../../src/db/meeting-documents.js';
import { randomUUID } from 'node:crypto';
import { estimateTokens } from '@clausetrace/nlp';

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

describe('meetingKeyterms', () => {
  it('sends the agenda, then the accepted glossary, then the most-said terms', async () => {
    const orgId = await createOrg(pool, 'keyterms-order-org');
    const earlier = await createMeeting(pool, { orgId, title: 'Earlier', severity: 'SEV-3' });
    await said(earlier, 21, 'checkout-svc');
    await addTerm(pool, orgId, { term: 'Razorpay', soundsLike: [], createdBy: null });
    await suggestTerms(pool, orgId, ['NotAccepted'], 'meeting');
    const now = await createMeeting(pool, { orgId, title: 'Now', severity: 'SEV-3' });

    const terms = await meetingKeyterms(pool, {
      orgId,
      meetingId: now,
      agenda: [{ text: 'Cart cache', status: 'pending', segmentIds: [] }],
    });
    expect(terms).toEqual(['Cart cache', 'Razorpay', 'checkout-svc']);
  });

  it('never goes over the worker’s caps, and accepted terms are never pushed out by frequency terms', async () => {
    const orgId = await createOrg(pool, 'keyterms-cap-org');
    const earlier = await createMeeting(pool, { orgId, title: 'Earlier', severity: 'SEV-3' });
    for (let i = 0; i < 10; i++) await said(earlier, 100 + i, `frequent-svc-${i}`);
    for (let i = 0; i < 60; i++) await addTerm(pool, orgId, { term: `Accepted${String(i).padStart(2, '0')}`, soundsLike: [], createdBy: null });
    const now = await createMeeting(pool, { orgId, title: 'Now', severity: 'SEV-3' });

    const terms = await meetingKeyterms(pool, { orgId, meetingId: now });
    expect(terms.length).toBeLessThanOrEqual(50);
    expect(terms.reduce((n, t) => n + estimateTokens(t), 0)).toBeLessThanOrEqual(300);
    expect(terms.some((t) => t.startsWith('frequent-svc'))).toBe(false);
  }, 30_000);

  it('never sends another team’s glossary', async () => {
    const orgId = await createOrg(pool, 'keyterms-iso-a');
    const other = await createOrg(pool, 'keyterms-iso-b');
    await addTerm(pool, other, { term: 'Their Secret', soundsLike: [], createdBy: null });
    const now = await createMeeting(pool, { orgId, title: 'Now', severity: 'SEV-3' });
    expect(await meetingKeyterms(pool, { orgId, meetingId: now })).not.toContain('Their Secret');
  });
});

describe('attached documents in a meeting’s keyterms (Stage 4)', () => {
  const attach = async (
    orgId: string,
    meetingId: string,
    entities: Array<{ type: 'SERVICE_NAME' | 'TECH' | 'QUANTITY'; canonicalValue: string }>,
  ) => {
    const { document } = await storeDocument(pool, {
      orgId,
      filename: `t-${randomUUID()}.md`,
      mime: 'text/markdown',
      bytes: 10,
      pages: null,
      contentHash: randomUUID(),
      passages: [
        { text: 'one', locator: 'A', embedding: new Float32Array(384).fill(0.01), entities },
        { text: 'two', locator: 'B', embedding: new Float32Array(384).fill(0.01), entities: entities.slice(0, 1) },
      ],
    });
    await attachDocument(pool, { orgId, meetingId, documentId: document.id, attachedBy: null });
  };

  it('takes the attached documents’ terms, most frequent first, without numbers', async () => {
    const orgId = await createOrg(pool, `kt-attached-${randomUUID()}`);
    const meeting = await createMeeting(pool, { orgId, title: 'Payments', severity: 'SEV-3' });
    await attach(orgId, meeting, [
      { type: 'SERVICE_NAME', canonicalValue: 'razorpay-webhook' },
      { type: 'TECH', canonicalValue: 'Nginx' },
      { type: 'QUANTITY', canonicalValue: '60 seconds' },
    ]);
    expect(await attachedDocumentTerms(pool, meeting)).toEqual(['razorpay-webhook', 'Nginx']);
  });

  it('sends the agenda, then the accepted glossary, then attached terms, then the team’s frequent terms', async () => {
    const orgId = await createOrg(pool, `kt-order-${randomUUID()}`);
    const other = await createMeeting(pool, { orgId, title: 'Other', severity: 'SEV-3' });
    await attach(orgId, other, [{ type: 'TECH', canonicalValue: 'Nginx' }]);
    await addTerm(pool, orgId, { term: 'Kubernetes', soundsLike: [], createdBy: null });
    const now = await createMeeting(pool, { orgId, title: 'Now', severity: 'SEV-3' });
    await attach(orgId, now, [{ type: 'TECH', canonicalValue: 'Sentry' }]);

    const terms = await meetingKeyterms(pool, {
      orgId,
      meetingId: now,
      agenda: [{ text: 'Checkout latency', status: 'pending', segmentIds: [] }],
    });
    expect(terms.slice(0, 3)).toEqual(['Checkout latency', 'Kubernetes', 'Sentry']);
    // Nginx is attached only to the other meeting, so here it can only come in as a frequency term.
    expect(terms.indexOf('Nginx')).toBeGreaterThan(2);
  });

  it('never lets an attached document push out an accepted term', async () => {
    const orgId = await createOrg(pool, `kt-cap-${randomUUID()}`);
    for (let i = 0; i < 60; i++) {
      await addTerm(pool, orgId, { term: `Accepted${String(i).padStart(2, '0')}`, soundsLike: [], createdBy: null });
    }
    const now = await createMeeting(pool, { orgId, title: 'Now', severity: 'SEV-3' });
    await attach(orgId, now, [{ type: 'TECH', canonicalValue: 'AttachedOnly' }]);

    const terms = await meetingKeyterms(pool, { orgId, meetingId: now });
    expect(terms.length).toBeLessThanOrEqual(50);
    expect(terms.every((t) => t.startsWith('Accepted'))).toBe(true);
    expect(terms).not.toContain('AttachedOnly');
  }, 30_000);
});
