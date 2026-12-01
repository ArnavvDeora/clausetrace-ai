import { describe, it, expect, afterEach } from 'vitest';
import WebSocket from 'ws';
import type { PcmChunk } from '@clausetrace/shared';
import { createRecallHub, type RecallHub } from '../src/sources/recall.js';

const TOKEN = 'a-token-of-at-least-sixteen';

function loud(): string {
  const b = Buffer.alloc(640);
  for (let i = 0; i < 320; i++) b.writeInt16LE(i % 2 === 0 ? 8000 : -8000, i * 2);
  return b.toString('base64');
}

/** Recall's audio_separate_raw.data envelope, as its docs give it. */
const audio = (id: number, name: string | null, buffer = loud()) =>
  JSON.stringify({
    event: 'audio_separate_raw.data',
    data: {
      data: {
        buffer,
        timestamp: { absolute: '2026-11-12T10:00:00Z', relative: 1.5 },
        participant: { id, name, is_host: false, platform: 'desktop', extra_data: null, email: null },
      },
      bot: { id: 'bot-1', metadata: {} },
    },
  });

function connect(hub: RecallHub, path: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${hub.port}${path}`);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
    ws.once('unexpected-response', (_req, res) => reject(new Error(`http ${res.statusCode}`)));
  });
}

let hub: RecallHub | null = null;
afterEach(async () => {
  await hub?.close();
  hub = null;
});

describe('the Recall hub', () => {
  it('hands over each participant’s audio under their name, until the meeting ends', async () => {
    hub = await createRecallHub({ port: 0 });
    hub.expect('m1', TOKEN);
    const chunks: PcmChunk[] = [];
    const done = (async () => {
      for await (const c of hub!.source('m1').subscribe('m1')) chunks.push(c);
    })();

    const ws = await connect(hub, `/recall/ws/m1?token=${TOKEN}`);
    ws.send(audio(100, 'Priya'));
    ws.send(audio(200, null));
    ws.send(audio(100, 'Priya', '')); // unmuted but silent: an empty packet
    ws.send(JSON.stringify({ event: 'participant_events.join', data: { data: { participant: { id: 300, name: 'Mei' } } } }));
    await new Promise((r) => setTimeout(r, 100));
    hub.end('m1');
    await done;
    ws.close();

    expect(chunks.map((c) => c.speaker)).toEqual(['Priya', 'Participant 200']);
    expect(chunks.every((c) => c.meetingId === 'm1' && c.pcm.length === 640)).toBe(true);
  });

  it('turns away a connection without the meeting’s token', async () => {
    hub = await createRecallHub({ port: 0 });
    hub.expect('m1', TOKEN);
    await expect(connect(hub, '/recall/ws/m1?token=wrong-token-value-here')).rejects.toThrow('401');
    await expect(connect(hub, '/recall/ws/m2?token=' + TOKEN)).rejects.toThrow('401');
  });

  it('keeps listening when Recall reconnects mid-meeting', async () => {
    hub = await createRecallHub({ port: 0 });
    hub.expect('m1', TOKEN);
    const chunks: PcmChunk[] = [];
    const done = (async () => {
      for await (const c of hub!.source('m1').subscribe('m1')) chunks.push(c);
    })();

    const first = await connect(hub, `/recall/ws/m1?token=${TOKEN}`);
    first.send(audio(1, 'Priya'));
    await new Promise((r) => setTimeout(r, 50));
    first.terminate();
    const second = await connect(hub, `/recall/ws/m1?token=${TOKEN}`);
    second.send(audio(2, 'Dev'));
    await new Promise((r) => setTimeout(r, 50));
    hub.end('m1');
    await done;
    second.close();

    expect(chunks.map((c) => c.speaker)).toEqual(['Priya', 'Dev']);
  });

  it('reports when the bot’s audio connection closes and when it comes back', async () => {
    const seen: string[] = [];
    hub = await createRecallHub({ port: 0, onConnection: (id, state) => seen.push(`${id}:${state}`) });
    hub.expect('m1', TOKEN);
    const first = await connect(hub, `/recall/ws/m1?token=${TOKEN}`);
    first.close();
    await new Promise((r) => setTimeout(r, 50));
    const second = await connect(hub, `/recall/ws/m1?token=${TOKEN}`);
    await new Promise((r) => setTimeout(r, 20));
    // Ended by us: the meeting is already closed, so no 'closed' report follows.
    hub.end('m1');
    second.close();
    await new Promise((r) => setTimeout(r, 50));
    expect(seen).toEqual(['m1:open', 'm1:closed', 'm1:open']);
  });

  it('does not accept connections for a meeting once it has ended', async () => {
    hub = await createRecallHub({ port: 0 });
    hub.expect('m1', TOKEN);
    hub.end('m1');
    await expect(connect(hub, `/recall/ws/m1?token=${TOKEN}`)).rejects.toThrow('401');
  });
});
