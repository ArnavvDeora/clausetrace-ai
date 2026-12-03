import { createHmac, randomUUID } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { signJwt } from '../src/auth/jwt.js';
import { createPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { createOrg, getMeeting } from '../src/db/meetings.js';
import { findMeetingByExternal, meetingPlatform } from '../src/db/platforms.js';
import { readAgenda } from '../src/db/briefs.js';
import { createServer, type PlatformJoin, type ServerDeps } from '../src/server.js';
import type { RecallClient } from '../src/integrations/recall.js';

const AUTH = 'a-test-secret-that-is-long-enough';
const ZOOM_SECRET = 'zoom-webhook-secret';
/** Zoom meeting uuids are unique per run: the test database keeps earlier runs' meetings. */
const RUN = randomUUID().slice(0, 8);
const u = (name: string) => `${name}-${RUN}==`;
let pool: Pool;
let orgId: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'platforms-endpoint');
});
afterAll(async () => {
  await pool.end();
});

/** Signs a body the way Zoom does: v0= hex HMAC of "v0:{timestamp}:{raw body}". */
function zoomPost(app: ReturnType<typeof createServer>, body: object, opts: { secret?: string; ts?: number } = {}) {
  const raw = JSON.stringify(body);
  const ts = String(opts.ts ?? Math.floor(Date.now() / 1000));
  const sig = `v0=${createHmac('sha256', opts.secret ?? ZOOM_SECRET).update(`v0:${ts}:${raw}`).digest('hex')}`;
  return request(app)
    .post('/integrations/zoom/webhook')
    .set('content-type', 'application/json')
    .set('x-zm-request-timestamp', ts)
    .set('x-zm-signature', sig)
    .send(raw);
}

function harness(over: Partial<ServerDeps> = {}) {
  const opened: Array<[string, PlatformJoin | undefined]> = [];
  const closed: string[] = [];
  const app = createServer({
    pool,
    authSecret: AUTH,
    allowLinks: true,
    platforms: { orgId, zoomWebhookSecret: ZOOM_SECRET, publicUrl: 'https://ct.example', recallWebhookToken: 'recall-hook-token' },
    onMeetingOpened: (id, _channel, platform) => opened.push([id, platform]),
    onMeetingClosed: (id) => closed.push(id),
    ...over,
  });
  return { app, opened, closed };
}

const started = (uuid: string) => ({
  event: 'meeting.rtms_started',
  event_ts: Date.now(),
  payload: {
    account_id: 'acc',
    meeting_id: 81234567890,
    meeting_uuid: uuid,
    rtms_stream_id: 'stream-1',
    server_urls: 'wss://rtms.zoom.example/sig',
    operator_id: 'op',
    is_original_host: true,
  },
});

describe('Zoom webhook', () => {
  it('answers Zoom’s URL validation challenge', async () => {
    const { app } = harness();
    const res = await zoomPost(app, { event: 'endpoint.url_validation', payload: { plainToken: 'abc123' } }).expect(200);
    expect(res.body).toEqual({
      plainToken: 'abc123',
      encryptedToken: createHmac('sha256', ZOOM_SECRET).update('abc123').digest('hex'),
    });
  });

  it('refuses a body Zoom did not sign, or one replayed later', async () => {
    const { app } = harness();
    await zoomPost(app, started(u('u-forged')), { secret: 'not-zoom' }).expect(401);
    await zoomPost(app, started(u('u-stale')), { ts: Math.floor(Date.now() / 1000) - 3600 }).expect(401);
    expect(await findMeetingByExternal(pool, 'zoom', u('u-forged'))).toBeNull();
  });

  it('opens a meeting when the stream starts, and tells the worker how to reach it', async () => {
    const { app, opened } = harness();
    await zoomPost(app, started(u('u-1'))).expect(200);

    const id = await findMeetingByExternal(pool, 'zoom', u('u-1'));
    expect(id).not.toBeNull();
    expect((await getMeeting(pool, id!))?.orgId).toBe(orgId);
    expect(opened).toEqual([
      [id, { source: 'zoom', zoom: { meetingUuid: u('u-1'), rtmsStreamId: 'stream-1', serverUrls: 'wss://rtms.zoom.example/sig' } }],
    ]);
  });

  it('reuses the meeting when Zoom redelivers, or restarts the stream', async () => {
    const { app, opened } = harness();
    await zoomPost(app, started(u('u-2'))).expect(200);
    await zoomPost(app, started(u('u-2'))).expect(200);
    const { rows } = await pool.query('select count(*)::int as n from meetings where external_id = $1', [u('u-2')]);
    expect(rows[0].n).toBe(1);
    expect(opened).toHaveLength(2);
  });

  it('closes the meeting when the stream stops, so its summary and memory are written', async () => {
    const { app, closed } = harness();
    await zoomPost(app, started(u('u-3'))).expect(200);
    const id = await findMeetingByExternal(pool, 'zoom', u('u-3'));
    await zoomPost(app, { event: 'meeting.rtms_stopped', payload: { meeting_uuid: u('u-3'), rtms_stream_id: 'stream-1', stop_reason: 6 } }).expect(200);
    expect(closed).toEqual([id]);
    expect((await getMeeting(pool, id!))?.closedAt).not.toBeNull();
  });

  it('is not there at all when Zoom is not configured', async () => {
    const { app } = harness({ platforms: { orgId } });
    await zoomPost(app, started(u('u-4'))).expect(404);
  });
});

function fakeRecall() {
  const bots: Array<{ meetingUrl: string; botName: string; wsUrl: string; meetingId?: string }> = [];
  const left: string[] = [];
  const client: RecallClient = {
    async createBot(b) {
      bots.push(b);
      return { id: `bot-${randomUUID()}` };
    },
    async leaveCall(id) {
      left.push(id);
    },
  };
  return { client, bots, left };
}

const viewer = () => `Bearer ${signJwt({ org: orgId, role: 'viewer' }, AUTH, 3600)}`;

describe('sending ClauseTrace into a Meet or Teams call', () => {
  it('opens the meeting, readies the worker, then sends Recall’s bot with a private audio address', async () => {
    const recall = fakeRecall();
    const { app, opened } = harness({ platforms: { orgId, publicUrl: 'https://ct.example', recall: recall.client } });

    const res = await request(app)
      .post('/api/meetings')
      .set('authorization', viewer())
      .send({ orgId, title: 'Design review', meetingUrl: 'https://meet.google.com/abc-defg-hij', agenda: ['Login'] })
      .expect(201);

    const id = res.body.id as string;
    expect(recall.bots).toHaveLength(1);
    expect(recall.bots[0]).toMatchObject({ meetingUrl: 'https://meet.google.com/abc-defg-hij', botName: 'ClauseTrace' });
    const ws = new URL(recall.bots[0]!.wsUrl);
    expect(`${ws.protocol}//${ws.host}${ws.pathname}`).toBe(`wss://ct.example/recall/ws/${id}`);
    const token = ws.searchParams.get('token')!;
    expect(token.length).toBeGreaterThanOrEqual(32);
    expect(opened).toEqual([[id, { source: 'recall', recall: { token } }]]);
    expect(await meetingPlatform(pool, id)).toMatchObject({ platform: 'recall', externalId: expect.stringMatching(/^bot-/) });
    expect((await readAgenda(pool, id)).map((a) => a.text)).toEqual(['Login']);
  });

  it('takes Teams links too, and refuses a link it does not recognise', async () => {
    const recall = fakeRecall();
    const { app } = harness({ platforms: { orgId, publicUrl: 'https://ct.example', recall: recall.client } });
    await request(app)
      .post('/api/meetings')
      .set('authorization', viewer())
      .send({ orgId, title: 'Teams sync', meetingUrl: 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_x' })
      .expect(201);
    await request(app)
      .post('/api/meetings')
      .set('authorization', viewer())
      .send({ orgId, title: 'Nope', meetingUrl: 'https://example.com/call' })
      .expect(400);
  });

  it('says so when Recall is not set up, instead of opening a meeting nobody can hear', async () => {
    const { app } = harness({ platforms: { orgId } });
    const res = await request(app)
      .post('/api/meetings')
      .set('authorization', viewer())
      .send({ orgId, title: 'x', meetingUrl: 'https://meet.google.com/abc-defg-hij' })
      .expect(501);
    expect(res.body.error).toBe('recall_not_configured');
  });

  it('closes the meeting when Recall says the call ended', async () => {
    const recall = fakeRecall();
    const { app, closed } = harness({ platforms: { orgId, publicUrl: 'https://ct.example', recall: recall.client, recallWebhookToken: 'recall-hook-token' } });
    const res = await request(app)
      .post('/api/meetings')
      .set('authorization', viewer())
      .send({ orgId, title: 'Ends itself', meetingUrl: 'https://meet.google.com/xyz-abcd-efg' })
      .expect(201);
    const botId = (await meetingPlatform(pool, res.body.id))!.externalId!;

    await request(app)
      .post('/integrations/recall/webhook?token=wrong')
      .send({ event: 'bot.call_ended', data: { data: { code: 'call_ended' }, bot: { id: botId } } })
      .expect(401);
    await request(app)
      .post('/integrations/recall/webhook?token=recall-hook-token')
      .send({ event: 'bot.call_ended', data: { data: { code: 'call_ended' }, bot: { id: botId } } })
      .expect(200);
    expect(closed).toEqual([res.body.id]);
  });

  it('closes once on bot.done however many paths race to close it, and says why', async () => {
    const recall = fakeRecall();
    const infos: Array<{ reason: string; closedAt: string }> = [];
    const { app, closed } = harness({
      platforms: { orgId, publicUrl: 'https://ct.example', recall: recall.client, recallWebhookToken: 'recall-hook-token' },
      onMeetingClosed: (id, _c, info) => {
        closed.push(id);
        if (info) infos.push(info);
      },
    });
    const res = await request(app)
      .post('/api/meetings')
      .set('authorization', viewer())
      .send({ orgId, title: 'Done twice', meetingUrl: 'https://meet.google.com/aaa-bbbb-ccc' })
      .expect(201);
    const botId = (await meetingPlatform(pool, res.body.id))!.externalId!;
    expect(recall.bots[0]!.meetingId).toBe(res.body.id);
    const done = { event: 'bot.done', data: { data: { code: 'done' }, bot: { id: botId } } };
    await request(app).post('/integrations/recall/webhook?token=recall-hook-token').send(done).expect(200);
    await request(app).post('/integrations/recall/webhook?token=recall-hook-token').send(done).expect(200);
    await request(app).post(`/api/meetings/${res.body.id}/close`).set('authorization', viewer()).expect(409);
    expect(closed).toEqual([res.body.id]);
    expect(infos[0]!.reason).toBe('recall:done');
    expect(Number.isNaN(Date.parse(infos[0]!.closedAt))).toBe(false);
    await new Promise((r) => setTimeout(r, 20));
    // Recall said the bot is out: no leave_call that could only error.
    expect(recall.left).toEqual([]);
  });

  it('matches a webhook by the meeting id in the bot metadata when the bot id is unknown', async () => {
    const recall = fakeRecall();
    const { app, closed } = harness({ platforms: { orgId, publicUrl: 'https://ct.example', recall: recall.client, recallWebhookToken: 'recall-hook-token' } });
    const res = await request(app)
      .post('/api/meetings')
      .set('authorization', viewer())
      .send({ orgId, title: 'Unlinked', meetingUrl: 'https://meet.google.com/ddd-eeee-fff' })
      .expect(201);
    await request(app)
      .post('/integrations/recall/webhook?token=recall-hook-token')
      .send({ event: 'bot.call_ended', data: { data: { code: 'call_ended' }, bot: { id: 'never-linked', metadata: { meeting_id: res.body.id } } } })
      .expect(200);
    expect(closed).toEqual([res.body.id]);
  });

  it('tells the bot to leave when the meeting is closed from the dashboard', async () => {
    const recall = fakeRecall();
    const { app } = harness({ platforms: { orgId, publicUrl: 'https://ct.example', recall: recall.client } });
    const res = await request(app)
      .post('/api/meetings')
      .set('authorization', viewer())
      .send({ orgId, title: 'Closed by us', meetingUrl: 'https://meet.google.com/qrs-tuvw-xyz' })
      .expect(201);
    const botId = (await meetingPlatform(pool, res.body.id))!.externalId;
    await request(app).post(`/api/meetings/${res.body.id}/close`).set('authorization', viewer()).expect(200);
    expect(recall.left).toEqual([botId]);
  });
});
