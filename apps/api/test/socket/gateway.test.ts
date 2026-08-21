import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import { io as ioClient, type Socket } from 'socket.io-client';
import type { TranscriptSegmentEvent } from '@clausetrace/shared';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createIncident } from '../../src/db/incidents.js';
import { insertSegment } from '../../src/db/segments.js';
import { attachGateway } from '../../src/socket/gateway.js';

let pool: Pool;
let incidentId: string;
let url: string;
let gateway: ReturnType<typeof attachGateway>;
const httpServer = createHttpServer();

const event = (segmentId: string, seq: string): TranscriptSegmentEvent => ({
  type: 'transcript:segment',
  incidentId,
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
  incidentId = await createIncident(pool, { orgId, title: 'Socket test', severity: 'SEV-2' });

  gateway = attachGateway(httpServer, { pool });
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
  it('delivers broadcasts only to subscribers of that incident', async () => {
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
    const subAck = once(sub, 'incident:subscribed');
    const otherAck = once(other, 'incident:subscribed');
    sub.emit('incident:subscribe', { incidentId });
    other.emit('incident:subscribe', { incidentId: '3f8a1c2e-0000-4000-8000-0000000000ff' });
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
      incidentId,
      externalId: 'r1',
      speaker: 'Priya',
      text: 'one',
      isFinal: true,
      ts: '2026-08-09T14:32:10.000Z',
      seq: '200-0',
    });
    await insertSegment(pool, {
      incidentId,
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

    sock.emit('incident:resync', { incidentId, lastSeq: '200-0' });
    await once(sock, 'incident:replay:done');

    expect(replayed.map((e) => e.segmentId)).toEqual(['r2']);
    sock.close();
  });

  it('sends the full history when lastSeq is null', async () => {
    const sock = connect();
    await connected(sock);
    const replayed: TranscriptSegmentEvent[] = [];
    sock.on('transcript:segment', (e) => replayed.push(e));

    sock.emit('incident:resync', { incidentId, lastSeq: null });
    await once(sock, 'incident:replay:done');

    expect(replayed.map((e) => e.segmentId)).toContain('r1');
    expect(replayed.map((e) => e.segmentId)).toContain('r2');
    sock.close();
  });

  it('ignores a malformed resync payload without crashing', async () => {
    const sock = connect();
    await connected(sock);
    sock.emit('incident:resync', { incidentId: 'not-a-uuid', lastSeq: null });
    const err = await once<{ error: string }>(sock, 'incident:error');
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

    client.emit('incident:subscribe', { incidentId });
    await new Promise((r) => setTimeout(r, 150));

    gateway.broadcast({
      type: 'entity:extracted',
      incidentId,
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
