import { describe, it, expect } from 'vitest';
import { BYTES_PER_MS, type PcmChunk } from '@clausetrace/shared';
import { DiscordVoiceSource } from '../src/sources/discord-voice.js';
import { FakeVoiceReceiver, stereo48 } from './fakes/discord.js';

const incidentId = '3f8a1c2e-0000-4000-8000-000000000021';

async function take(src: AsyncIterable<PcmChunk>, n: number): Promise<PcmChunk[]> {
  const out: PcmChunk[] = [];
  for await (const c of src) {
    out.push(c);
    if (out.length === n) break;
  }
  return out;
}

/** Waits until the receiver reports it has joined. */
async function untilJoined(r: FakeVoiceReceiver, ms = 2000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (r.joined !== null) return;
    await new Promise((res) => setTimeout(res, 10));
  }
  throw new Error('timed out waiting for join');
}

describe('DiscordVoiceSource', () => {
  it('joins the configured channel before yielding audio', async () => {
    const receiver = new FakeVoiceReceiver();
    const src = new DiscordVoiceSource({ receiver, channelId: 'chan-1', vad: false });
    const collected = take(src.subscribe(incidentId), 1);
    await untilJoined(receiver);
    expect(receiver.joined).toBe('chan-1');
    receiver.speak('u1', 'Priya', stereo48(20, 4000));
    await collected;
    receiver.end();
  });

  it('converts 48 kHz stereo to 16 kHz mono at 32 bytes per ms', async () => {
    const receiver = new FakeVoiceReceiver();
    const src = new DiscordVoiceSource({ receiver, channelId: 'c', vad: false });
    const collected = take(src.subscribe(incidentId), 1);
    await untilJoined(receiver);
    receiver.speak('u1', 'Priya', stereo48(20, 4000)); // 20 ms
    const [chunk] = await collected;
    expect(chunk!.pcm.byteLength).toBe(20 * BYTES_PER_MS); // 640
    receiver.end();
  });

  it('labels each chunk with the speaker display name', async () => {
    const receiver = new FakeVoiceReceiver();
    const src = new DiscordVoiceSource({ receiver, channelId: 'c', vad: false });
    const collected = take(src.subscribe(incidentId), 1);
    await untilJoined(receiver);
    receiver.speak('u1', 'Priya', stereo48(20, 4000));
    const [chunk] = await collected;
    expect(chunk!.speaker).toBe('Priya');
    expect(chunk!.incidentId).toBe(incidentId);
    receiver.end();
  });

  it('interleaves audio from multiple concurrent speakers', async () => {
    const receiver = new FakeVoiceReceiver();
    const src = new DiscordVoiceSource({ receiver, channelId: 'c', vad: false });
    const collected = take(src.subscribe(incidentId), 2);
    await untilJoined(receiver);
    receiver.speak('u1', 'Priya', stereo48(20, 4000));
    receiver.speak('u2', 'Dev', stereo48(20, 4000));
    const chunks = await collected;
    expect(new Set(chunks.map((c) => c.speaker))).toEqual(new Set(['Priya', 'Dev']));
    receiver.end();
  });

  it('drops silent chunks when the vad gate is enabled', async () => {
    const receiver = new FakeVoiceReceiver();
    const src = new DiscordVoiceSource({ receiver, channelId: 'c', vad: true });
    const collected = take(src.subscribe(incidentId), 1);
    await untilJoined(receiver);
    receiver.speak('u1', 'Priya', stereo48(20, 0)); // silence — must be dropped
    receiver.speak('u1', 'Priya', stereo48(20, 6000)); // speech — must pass
    const [chunk] = await collected;
    // If silence had passed, the first chunk would be all zeros.
    expect(Buffer.from(chunk!.pcm).readInt16LE(0)).not.toBe(0);
    receiver.end();
  });

  it('leaves the channel when iteration ends', async () => {
    const receiver = new FakeVoiceReceiver();
    const src = new DiscordVoiceSource({ receiver, channelId: 'c', vad: false });
    const collected = take(src.subscribe(incidentId), 1);
    await untilJoined(receiver);
    receiver.speak('u1', 'Priya', stereo48(20, 4000));
    await collected;
    await new Promise((r) => setTimeout(r, 50));
    expect(receiver.left).toBe(true);
    receiver.end();
  });
});
