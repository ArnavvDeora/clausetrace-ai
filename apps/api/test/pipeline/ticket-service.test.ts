import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { Pool } from 'pg';
import type { TicketFiledEvent } from '@clausetrace/shared';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { insertSegment } from '../../src/db/segments.js';
import { meetingActionItems } from '../../src/db/actions.js';
import { createTicketService } from '../../src/pipeline/ticket-service.js';
import type { TicketAgent, TicketContext, TicketItem } from '../../src/pipeline/tickets.js';

let pool: Pool;
let orgId: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'ticket-service-org');
});
afterAll(async () => {
  await pool.end();
});

function recordingAgent() {
  const filed: Array<{ item: TicketItem; ctx: TicketContext }> = [];
  const agent: TicketAgent = {
    async file(item, ctx) {
      filed.push({ item, ctx });
      return { action: 'created', number: 42, url: 'https://github.com/acme/app/issues/42', steps: 2, decidedBy: 'llm' };
    },
  };
  return { agent, filed };
}

describe('the ticket service', () => {
  it('gives the agent the meeting and the lines the item cites, records the issue, and tells the room', async () => {
    const m = await createMeeting(pool, { orgId, title: 'Auth service planning', severity: 'SEV-3' });
    await insertSegment(pool, { meetingId: m, externalId: 's1', speaker: 'Priya', text: "who's building the store", isFinal: true, ts: new Date().toISOString(), seq: '1-0' });
    await insertSegment(pool, { meetingId: m, externalId: 's2', speaker: 'Dev', text: "I'll build it by friday", isFinal: true, ts: new Date().toISOString(), seq: '2-0' });
    const { agent, filed } = recordingAgent();
    const events: TicketFiledEvent[] = [];
    const service = createTicketService({ pool, agent, publicUrl: 'https://ct.example', emit: (e) => events.push(e) });

    const r = await service.file(m, { text: 'Dev builds the session store', owner: 'Dev', segmentIds: ['s1', 's2'] });

    expect(r.action).toBe('created');
    expect(filed[0]!.ctx).toMatchObject({
      meetingTitle: 'Auth service planning',
      dashboardUrl: `https://ct.example/?meeting=${m}`,
      lines: [
        { id: 's1', speaker: 'Priya', text: "who's building the store" },
        { id: 's2', speaker: 'Dev', text: "I'll build it by friday" },
      ],
    });
    expect((await meetingActionItems(pool, m))[0]!.issue).toEqual({ number: 42, url: 'https://github.com/acme/app/issues/42' });
    expect(events).toEqual([
      expect.objectContaining({ type: 'ticket:filed', meetingId: m, text: 'Dev builds the session store', action: 'created', number: 42 }),
    ]);
  });

  it('logs when the task was deleted while its issue was being filed', async () => {
    const m = await createMeeting(pool, { orgId, title: 'Vanishing task', severity: 'SEV-3' });
    const agent: TicketAgent = {
      async file() {
        await pool.query('delete from tasks where meeting_id = $1', [m]);
        return { action: 'created', number: 5, url: 'https://github.com/acme/app/issues/5', steps: 1, decidedBy: 'llm' };
      },
    };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await createTicketService({ pool, agent, emit: () => undefined }).file(m, { text: 'Gone soon', owner: null, segmentIds: [] });
      expect(spy.mock.calls.some((c) => String(c[0]).includes('issue filed but task missing'))).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it('files an item once: asking again returns the issue it already has', async () => {
    const m = await createMeeting(pool, { orgId, title: 'Twice', severity: 'SEV-3' });
    const { agent, filed } = recordingAgent();
    const service = createTicketService({ pool, agent, emit: () => undefined });
    await service.file(m, { text: 'Write the docs', owner: null, segmentIds: [] });
    const again = await service.file(m, { text: 'Write the docs', owner: null, segmentIds: [] });
    expect(filed).toHaveLength(1);
    expect(again).toMatchObject({ action: 'created', number: 42 });
  });

  it('tells the agent what this meeting already filed, one filing at a time (CT-07)', async () => {
    const m = await createMeeting(pool, { orgId, title: 'Near duplicates', severity: 'SEV-3' });
    const { agent, filed } = recordingAgent();
    const service = createTicketService({ pool, agent, emit: () => undefined });
    await Promise.all([
      service.file(m, { text: 'Open an issue for the 502 on the Razorpay webhook', owner: null, segmentIds: [] }),
      service.file(m, { text: 'Fix the Razorpay webhook 502', owner: 'Kabir', segmentIds: [] }),
    ]);
    expect(filed).toHaveLength(2);
    expect(filed[0]!.ctx.filedInMeeting).toEqual([]);
    // The second saw the first's issue, because they ran one after the other.
    expect(filed[1]!.ctx.filedInMeeting).toEqual([
      { number: 42, text: 'Open an issue for the 502 on the Razorpay webhook' },
    ]);
  });

  it('files two requests for the same item made at once only once', async () => {
    const m = await createMeeting(pool, { orgId, title: 'Racing', severity: 'SEV-3' });
    const { agent, filed } = recordingAgent();
    const service = createTicketService({ pool, agent, emit: () => undefined });
    await Promise.all([
      service.file(m, { text: 'Same item', owner: null, segmentIds: [] }),
      service.file(m, { text: 'Same item', owner: null, segmentIds: [] }),
    ]);
    expect(filed).toHaveLength(1);
  });
});
