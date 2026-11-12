import { createHmac } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, afterEach } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import type { PcmChunk } from '@clausetrace/shared';
import { ZoomRtmsSource, rtmsSignature } from '../src/sources/zoom-rtms.js';

const CLIENT_ID = 'client-id';
const SECRET = 'client-secret';
const MEETING = 'meeting-uuid==';
const STREAM = 'stream-1';

/** 20 ms of a loud square wave at 16 kHz mono S16LE: clearly speech to the VAD gate. */
function loud(): Buffer {
  const b = Buffer.alloc(640);
  for (let i = 0; i < 320; i++) b.writeInt16LE(i % 2 === 0 ? 8000 : -8000, i * 2);
  return b;
}

interface Fake {
  url: string;
  signaling: unknown[];
  media: unknown[];
  close(): Promise<void>;
}

/** Zoom's side of the protocol, as the RTMS docs describe it. */
async function fakeRtms(opts: { audio: Array<{ user: string; id: number }>; rejectSignature?: boolean }): Promise<Fake> {
  const wss = new WebSocketServer({ port: 0 });
  await new Promise<void>((r) => wss.once('listening', () => r()));
  const port = (wss.address() as AddressInfo).port;
  const fake: Fake = {
    url: `ws://127.0.0.1:${port}/signal`,
    signaling: [],
    media: [],
    close: () => new Promise((r) => wss.close(() => r())),
  };
  let mediaSocket: WebSocket | null = null;

  wss.on('connection', (ws, req) => {
    const send = (m: object) => ws.send(JSON.stringify(m));
    if (req.url === '/signal') {
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw));
        fake.signaling.push(m);
        if (m.msg_type === 1) {
          const ok = !opts.rejectSignature && m.signature === rtmsSignature(CLIENT_ID, SECRET, MEETING, STREAM);
          send(
            ok
              ? { msg_type: 2, status_code: 0, media_server: { server_urls: { audio: `ws://127.0.0.1:${port}/media`, all: 'ws://x' } } }
              : { msg_type: 2, status_code: 7, reason: 'invalid signature' },
          );
          send({ msg_type: 12, timestamp: 1234 });
        }
        if (m.msg_type === 7) {
          for (const a of opts.audio) {
            mediaSocket?.send(
              JSON.stringify({
                msg_type: 14,
                content: { user_id: a.id, user_name: a.user, data: loud().toString('base64'), timestamp: 1 },
              }),
            );
          }
          // The meeting ends: Zoom closes the stream.
          setTimeout(() => mediaSocket?.close(), 50);
        }
      });
    } else {
      mediaSocket = ws;
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw));
        fake.media.push(m);
        if (m.msg_type === 3) send({ msg_type: 4, status_code: 0 });
      });
    }
  });
  return fake;
}

async function collect(source: ZoomRtmsSource): Promise<PcmChunk[]> {
  const out: PcmChunk[] = [];
  for await (const c of source.subscribe('m1')) out.push(c);
  return out;
}

let fake: Fake | null = null;
afterEach(async () => {
  await fake?.close();
  fake = null;
});

describe('ZoomRtmsSource', () => {
  it('signs the handshake as Zoom specifies: hex HMAC of "clientId,meetingUuid,streamId"', () => {
    expect(rtmsSignature(CLIENT_ID, SECRET, MEETING, STREAM)).toBe(
      createHmac('sha256', SECRET).update(`${CLIENT_ID},${MEETING},${STREAM}`).digest('hex'),
    );
  });

  it('hands over each participant’s audio under their own name, until Zoom closes the stream', async () => {
    fake = await fakeRtms({ audio: [{ user: 'Priya', id: 1 }, { user: 'Dev', id: 2 }, { user: '', id: 3 }] });
    const chunks = await collect(
      new ZoomRtmsSource({ clientId: CLIENT_ID, clientSecret: SECRET, meetingUuid: MEETING, rtmsStreamId: STREAM, serverUrls: fake.url }),
    );

    expect(chunks.map((c) => c.speaker)).toEqual(['Priya', 'Dev', 'Participant 3']);
    expect(chunks.every((c) => c.meetingId === 'm1')).toBe(true);
    expect(Buffer.from(chunks[0]!.pcm).equals(loud())).toBe(true);
  });

  it('asks for separate 16 kHz mono L16 audio per participant, and says when it is ready', async () => {
    fake = await fakeRtms({ audio: [{ user: 'Priya', id: 1 }] });
    await collect(
      new ZoomRtmsSource({ clientId: CLIENT_ID, clientSecret: SECRET, meetingUuid: MEETING, rtmsStreamId: STREAM, serverUrls: fake.url }),
    );

    expect(fake.media[0]).toMatchObject({
      msg_type: 3,
      meeting_uuid: MEETING,
      rtms_stream_id: STREAM,
      media_type: 1,
      media_params: { audio: { content_type: 2, sample_rate: 1, channel: 1, codec: 1, data_opt: 2 } },
    });
    expect(fake.signaling).toContainEqual({ msg_type: 7, rtms_stream_id: STREAM });
  });

  it('answers keep-alives, or Zoom would drop the stream after three misses', async () => {
    fake = await fakeRtms({ audio: [] });
    await collect(
      new ZoomRtmsSource({ clientId: CLIENT_ID, clientSecret: SECRET, meetingUuid: MEETING, rtmsStreamId: STREAM, serverUrls: fake.url }),
    );
    expect(fake.signaling).toContainEqual({ msg_type: 13, timestamp: 1234 });
  });

  it('fails loudly when Zoom refuses the handshake', async () => {
    fake = await fakeRtms({ audio: [], rejectSignature: true });
    await expect(
      collect(
        new ZoomRtmsSource({ clientId: CLIENT_ID, clientSecret: SECRET, meetingUuid: MEETING, rtmsStreamId: STREAM, serverUrls: fake.url }),
      ),
    ).rejects.toThrow(/status 7/);
  });
});

describe('ZoomRtmsSource.stop', () => {
  it('ends the stream when the meeting is closed on our side', async () => {
    fake = await fakeRtms({ audio: [] });
    const source = new ZoomRtmsSource({ clientId: CLIENT_ID, clientSecret: SECRET, meetingUuid: MEETING, rtmsStreamId: STREAM, serverUrls: fake.url.replace('/signal', '/hold') });
    const done = collect(source);
    await new Promise((r) => setTimeout(r, 100));
    source.stop();
    await expect(done).resolves.toEqual([]);
  });
});
