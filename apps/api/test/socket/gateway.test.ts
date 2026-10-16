import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import { io as ioClient, type Socket } from 'socket.io-client';
import type { SetStateRequest, TranscriptSegmentEvent } from '@clausetrace/shared';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { insertSegment } from '../../src/db/segments.js';
import { attachGateway, type MeetingSnapshot } from '../../src/socket/gateway.js';

let pool: Pool;
let meetingId: string;
let url: string;
let gateway: ReturnType<typeof attachGateway>;

/** Defaults to permitting everything, which is the development posture. */
let authorise: (meetingId: string, token: string | null) => Promise<boolean> = async () => true;

/** Swapped per test, so the gateway stays a transport and the tests stay hermetic. */
let setStateHandler: (req: SetStateRequest) => Promise<void> = async () => undefined;
let snapshotFor: (meetingId: string) => Promise<MeetingSnapshot> = async () => ({
  state: null,
  entities: [],
  matches: null,
  notes: null,
  meetingType: null,
  contradictions: [],
});
const httpServer = createHttpServer();

const event = (segmentId: string, seq: string): TranscriptSegmentEvent => ({
  type: 'transcript:segment',
  meetingId,
  seq,
  segmentId,
  speaker: 'Priya',
  text: 'ERR_5011',
  isFinal: true,
  ts: '2026-08-09T14:32:10.000Z',
});

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  const orgId = await createOrg(pool, 'socket-org');
  meetingId = await createMeeting(pool, { orgId, title: 'Socket test', severity: 'SEV-2' });

  gateway = attachGateway(httpServer, {
    pool,
    onSetState: (req) => setStateHandler(req),
    authorise: (meetingId, token) => authorise(meetingId, token),
    snapshot: (id) => snapshotFor(id),
  });
  await new Promise<void>((r) => httpServer.listen(0, r));
  url = `http://localhost:${(httpServer.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await gateway.close();
  httpServer.close();
  await pool.end();
});

function connect(): Socket {
  return ioClient(url, { transports: ['websocket'], forceNew: true });
}

function once<T>(socket: Socket, ev: string): Promise<T> {
  return new Promise((resolve) => socket.once(ev, resolve));
}

/**
 * Resolves immediately if the socket is already connected. Awaiting
 * `once(socket, 'connect')` races: a socket that connects while an earlier
 * await is pending fires the event before the listener is attached, and the
 * test then hangs forever.
 */
function connected(socket: Socket): Promise<void> {
  if (socket.connected) return Promise.resolve();
  return new Promise((resolve) => socket.once('connect', () => resolve()));
}

describe('gateway', () => {
  it('delivers broadcasts only to subscribers of that meeting', async () => {
    const sub = connect();
    const other = connect();
    await connected(sub);
    await connected(other);

    const received: TranscriptSegmentEvent[] = [];
    const otherReceived: TranscriptSegmentEvent[] = [];
    sub.on('transcript:segment', (e) => received.push(e));
    other.on('transcript:segment', (e) => otherReceived.push(e));

    // Wait for the server's join acknowledgement rather than a fixed timer —
    // a sleep here loses under parallel test load and makes the suite flaky.
    const subAck = once(sub, 'meeting:subscribed');
    const otherAck = once(other, 'meeting:subscribed');
    sub.emit('meeting:subscribe', { meetingId });
    other.emit('meeting:subscribe', { meetingId: '3f8a1c2e-0000-4000-8000-0000000000ff' });
    await Promise.all([subAck, otherAck]);

    const delivered = once<TranscriptSegmentEvent>(sub, 'transcript:segment');
    gateway.broadcast(event('g1', '100-0'));
    await delivered;

    expect(received.map((e) => e.segmentId)).toEqual(['g1']);
    expect(otherReceived).toHaveLength(0);
    sub.close();
    other.close();
  });

  it('replays only segments after lastSeq on resync', async () => {
    await insertSegment(pool, {
      meetingId,
      externalId: 'r1',
      speaker: 'Priya',
      text: 'one',
      isFinal: true,
      ts: '2026-08-09T14:32:10.000Z',
      seq: '200-0',
    });
    await insertSegment(pool, {
      meetingId,
      externalId: 'r2',
      speaker: 'Dev',
      text: 'two',
      isFinal: true,
      ts: '2026-08-09T14:32:11.000Z',
      seq: '201-0',
    });

    const sock = connect();
    await connected(sock);
    const replayed: TranscriptSegmentEvent[] = [];
    sock.on('transcript:segment', (e) => replayed.push(e));

    sock.emit('meeting:resync', { meetingId, lastSeq: '200-0' });
    await once(sock, 'meeting:replay:done');

    expect(replayed.map((e) => e.segmentId)).toEqual(['r2']);
    sock.close();
  });

  it('sends the full history when lastSeq is null', async () => {
    const sock = connect();
    await connected(sock);
    const replayed: TranscriptSegmentEvent[] = [];
    sock.on('transcript:segment', (e) => replayed.push(e));

    sock.emit('meeting:resync', { meetingId, lastSeq: null });
    await once(sock, 'meeting:replay:done');

    expect(replayed.map((e) => e.segmentId)).toContain('r1');
    expect(replayed.map((e) => e.segmentId)).toContain('r2');
    sock.close();
  });

  it('ignores a malformed resync payload without crashing', async () => {
    const sock = connect();
    await connected(sock);
    sock.emit('meeting:resync', { meetingId: 'not-a-uuid', lastSeq: null });
    const err = await once<{ error: string }>(sock, 'meeting:error');
    expect(err.error).toBe('invalid_resync');
    sock.close();
  });
});

describe('broadcast — the whole event union', () => {
  it('delivers an entity on its own channel, not the transcript one', async () => {
    // Every server event carries its name in `type`, and the client listens per
    // channel. Emitting them all as transcript:segment would make the client drop
    // them at the schema boundary, silently.
    const client = connect();
    await connected(client);

    const transcripts: unknown[] = [];
    client.on('transcript:segment', (e: unknown) => transcripts.push(e));
    const entity = once<{ value: string }>(client, 'entity:extracted');

    client.emit('meeting:subscribe', { meetingId });
    await new Promise((r) => setTimeout(r, 150));

    gateway.broadcast({
      type: 'entity:extracted',
      meetingId,
      seq: '9-0',
      entityId: 'ERROR_CODE:ERR_5011',
      entityType: 'ERROR_CODE',
      value: 'ERR_5011',
      confidence: 0.9,
      mentions: [{ segmentId: 'seg-1', charStart: 0, charEnd: 8 }],
    });

    expect((await entity).value).toBe('ERR_5011');
    expect(transcripts).toHaveLength(0);
    client.close();
  }, 20000);
});

describe('meeting:setState', () => {
  it('hands a valid request to the server', async () => {
    const sock = connect();
    await connected(sock);

    const received: unknown[] = [];
    setStateHandler = async (req) => {
      received.push(req);
    };

    sock.emit('meeting:setState', { meetingId, state: 'MITIGATING', actor: 'priya' });
    await once(sock, 'meeting:state:ack');

    expect(received).toEqual([{ meetingId, state: 'MITIGATING', actor: 'priya' }]);
    sock.close();
  });

  it('refuses a malformed request and never reaches the handler', async () => {
    const sock = connect();
    await connected(sock);

    let called = false;
    setStateHandler = async () => {
      called = true;
    };

    sock.emit('meeting:setState', { meetingId, state: 'ON_FIRE', actor: 'priya' });
    const err = await once<{ error: string }>(sock, 'meeting:error');

    expect(err.error).toBe('invalid_set_state');
    expect(called).toBe(false);
    sock.close();
  });

  it('reports a handler failure instead of taking the socket down', async () => {
    // A rejected state change is a message to one commander, not a reason to drop
    // every other client in the room.
    const sock = connect();
    await connected(sock);

    setStateHandler = async () => {
      throw new Error('no such meeting');
    };

    sock.emit('meeting:setState', { meetingId, state: 'RESOLVED', actor: 'priya' });
    const err = await once<{ error: string }>(sock, 'meeting:error');

    expect(err.error).toBe('set_state_failed');
    expect(sock.connected).toBe(true);
    sock.close();
  });
});

describe('resync restores the room', () => {
  it('sends state, entities and matches before the transcript, then done', async () => {
    // Acceptance criterion 8: a reconnecting commander gets the whole room back, not
    // a transcript with an empty context rail.
    snapshotFor = async () => ({
      state: {
        type: 'meeting:state' as const,
        meetingId,
        seq: '0-0',
        state: 'MITIGATING' as const,
        since: '2026-08-09T14:30:00.000Z',
        actor: 'priya',
      },
      entities: [
        {
          type: 'entity:extracted' as const,
          meetingId,
          seq: '0-1',
          entityId: 'ERROR_CODE:ERR_5011',
          entityType: 'ERROR_CODE' as const,
          value: 'ERR_5011',
          confidence: 0.9,
          mentions: [{ segmentId: 'r1', charStart: 0, charEnd: 8 }],
        },
      ],
      matches: {
        type: 'match:historical' as const,
        meetingId,
        seq: '0-2',
        queryId: 'q-1',
        matches: [],
      },
      notes: {
        type: 'notes:update' as const,
        meetingId,
        seq: '0-3',
        version: 2,
        notes: { decisions: [{ text: 'Roll back', segmentIds: ['r1'] }] },
      },
      meetingType: {
        type: 'meeting:type' as const,
        meetingId,
        seq: '0-4',
        meetingType: 'incident' as const,
        source: 'user' as const,
        confidence: null,
        reason: null,
      },
      contradictions: [
        {
          type: 'memory:contradiction' as const,
          meetingId,
          seq: '0-5',
          decision: 'Roll forward instead',
          segmentIds: ['r1'],
          relation: 'contradicts' as const,
          reason: 'The team agreed to roll back.',
          previous: { docId: 'd1', title: 'Roll back', date: '2026-10-03', meetingId: null },
        },
      ],
    });

    const sock = connect();
    await connected(sock);

    const order: string[] = [];
    for (const channel of [
      'meeting:state',
      'meeting:type',
      'notes:update',
      'entity:extracted',
      'match:historical',
      'memory:contradiction',
      'transcript:segment',
    ]) {
      sock.on(channel, () => order.push(channel));
    }

    sock.emit('meeting:resync', { meetingId, lastSeq: null });
    await once(sock, 'meeting:replay:done');

    expect(order.slice(0, 6)).toEqual([
      'meeting:state',
      'meeting:type',
      'notes:update',
      'entity:extracted',
      'match:historical',
      'memory:contradiction',
    ]);
    expect(order).toContain('transcript:segment');
    sock.close();
  });

  it('replays the transcript even when the meeting has no context yet', async () => {
    snapshotFor = async () => ({
      state: null,
      entities: [],
      matches: null,
      notes: null,
      meetingType: null,
      contradictions: [],
    });

    const sock = connect();
    await connected(sock);
    const replayed: TranscriptSegmentEvent[] = [];
    sock.on('transcript:segment', (e) => replayed.push(e));

    sock.emit('meeting:resync', { meetingId, lastSeq: null });
    await once(sock, 'meeting:replay:done');

    expect(replayed.length).toBeGreaterThan(0);
    sock.close();
  });
});

describe('gateway — tenancy', () => {
  it('refuses to join a meeting the caller cannot see', async () => {
    // The socket is the other door into a meeting. An api that scopes its HTTP
    // endpoints and not this one is not scoped.
    authorise = async () => false;
    const sock = connect();
    await connected(sock);

    sock.emit('meeting:subscribe', { meetingId });
    const err = await once<{ error: string }>(sock, 'meeting:error');

    expect(err.error).toBe('forbidden');
    sock.close();
  });

  it('refuses to resync a meeting the caller cannot see', async () => {
    authorise = async () => false;
    const sock = connect();
    await connected(sock);

    sock.emit('meeting:resync', { meetingId, lastSeq: null });
    const err = await once<{ error: string }>(sock, 'meeting:error');

    expect(err.error).toBe('forbidden');
    sock.close();
  });

  it('refuses to set the state of a meeting the caller cannot see', async () => {
    authorise = async () => false;
    let called = false;
    setStateHandler = async () => {
      called = true;
    };

    const sock = connect();
    await connected(sock);
    sock.emit('meeting:setState', { meetingId, state: 'MITIGATING', actor: 'mallory' });
    const err = await once<{ error: string }>(sock, 'meeting:error');

    expect(err.error).toBe('forbidden');
    expect(called).toBe(false);
    sock.close();
  });

  it('lets an authorised client in, as before', async () => {
    authorise = async () => true;
    const sock = connect();
    await connected(sock);

    sock.emit('meeting:subscribe', { meetingId });
    await once(sock, 'meeting:subscribed');

    sock.close();
  });
});
