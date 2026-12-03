import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import { io as ioClient, type Socket } from 'socket.io-client';
import type { TaskUpdateEvent } from '@clausetrace/shared';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createMeeting, createOrg } from '../../src/db/meetings.js';
import { attachGateway } from '../../src/socket/gateway.js';
import { createAuthenticator } from '../../src/auth/session.js';
import { createSocketAuth } from '../../src/auth/socket.js';
import { makeMember, TEST_SECRET } from '../helpers/accounts.js';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

let pool: Pool;
let url: string;
let gateway: ReturnType<typeof attachGateway>;
let orgA: string;
let orgB: string;
let meetingA: string;
const httpServer = createHttpServer();
const open: Socket[] = [];

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgA = await createOrg(pool, 'tasks-socket-a');
  orgB = await createOrg(pool, 'tasks-socket-b');
  meetingA = await createMeeting(pool, { orgId: orgA, title: 'Socket tasks', severity: 'SEV-3' });
  const authenticator = createAuthenticator({ secret: TEST_SECRET, pool, allowLinks: false });
  gateway = attachGateway(httpServer, {
    pool,
    onSetState: async () => undefined,
    snapshot: async () => ({ state: null, entities: [], matches: null, notes: null, meetingType: null, contradictions: [] }),
    ...createSocketAuth(pool, authenticator),
  });
  await new Promise<void>((r) => httpServer.listen(0, r));
  url = `http://localhost:${(httpServer.address() as AddressInfo).port}`;
});
afterAll(async () => {
  for (const s of open) s.close();
  await gateway.close();
  httpServer.close();
  await pool.end();
});

async function connected(token: string): Promise<Socket> {
  const s = ioClient(url, { transports: ['websocket'], forceNew: true, reconnection: false, auth: { token } });
  open.push(s);
  await new Promise((r) => s.once('connect', r));
  return s;
}

describe('task:update', () => {
  it('reaches every member of the team, once, and nobody in another team', async () => {
    const viewer = await connected((await makeMember(pool, orgA, 'viewer')).token);
    const outsider = await connected((await makeMember(pool, orgB, 'owner')).token);
    // Also in the meeting room: must still get the event only once.
    viewer.emit('meeting:subscribe', { meetingId: meetingA });
    await new Promise((r) => viewer.once('meeting:subscribed', r));
    const got: TaskUpdateEvent[] = [];
    const leaked: TaskUpdateEvent[] = [];
    viewer.on('task:update', (e: TaskUpdateEvent) => got.push(e));
    outsider.on('task:update', (e: TaskUpdateEvent) => leaked.push(e));
    const event: TaskUpdateEvent = { type: 'task:update', orgId: orgA, meetingId: meetingA, taskIds: ['3f8a1c2e-0000-4000-8000-000000000010'], action: 'upsert' };
    gateway.broadcastTask(event);
    await new Promise((r) => setTimeout(r, 200));
    expect(got).toEqual([event]);
    expect(leaked).toEqual([]);
  });
});
