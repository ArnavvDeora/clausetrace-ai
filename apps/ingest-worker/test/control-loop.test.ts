import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  createRedis,
  CONTROL_STREAM,
  publishControl,
  ensureControlGroup,
  type RedisClient,
} from '@clausetrace/bus';
import { startControlLoop } from '../src/control.js';
import { CONSENT_TEXT } from '../src/sources/discord-voice.js';

let redis: RedisClient;
const incidentId = '3f8a1c2e-0000-4000-8000-000000000040';

beforeAll(async () => {
  redis = createRedis();
  await redis.del(CONTROL_STREAM);
});
afterAll(async () => {
  await redis.quit();
});

async function waitFor(fn: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('timed out');
}

describe('startControlLoop', () => {
  it('announces consent before starting capture, and stops on leave', async () => {
    await ensureControlGroup(redis, 'loop-1');
    const order: string[] = [];
    const consented: string[] = [];

    // Records into the SAME array as startCapture, so the ordering assertion
    // below actually proves consent-before-capture rather than assuming it.
    const announcer = {
      announced: [] as Array<{ channelId: string; text: string }>,
      async announce(channelId: string, text: string): Promise<string> {
        this.announced.push({ channelId, text });
        order.push('announce');
        return 'msg-1';
      },
    };

    const loop = startControlLoop({
      redis: createRedis(),
      group: 'loop-1',
      consumer: 'c1',
      announcer,
      onConsent: async (_id, messageId) => {
        consented.push(messageId);
      },
      startCapture: async () => {
        order.push('capture');
      },
      stopCapture: async () => {
        order.push('stop');
      },
    });

    await publishControl(redis, { type: 'join', incidentId, channelId: 'chan-1' });
    await waitFor(() => order.includes('capture'));

    expect(announcer.announced).toEqual([{ channelId: 'chan-1', text: CONSENT_TEXT }]);
    // Consent must be posted BEFORE any audio is captured — a legal requirement.
    expect(order).toEqual(['announce', 'capture']);
    expect(consented).toEqual(['msg-1']);

    await publishControl(redis, { type: 'leave', incidentId, channelId: null });
    await waitFor(() => order.includes('stop'));

    loop.stop();
    await loop.done;
  }, 20000);

  it('skips the announcement when the join carries no channel', async () => {
    await ensureControlGroup(redis, 'loop-2');
    const announced: string[] = [];
    let started = false;

    const loop = startControlLoop({
      redis: createRedis(),
      group: 'loop-2',
      consumer: 'c1',
      announcer: {
        async announce(channelId: string): Promise<string> {
          announced.push(channelId);
          return 'msg-x';
        },
      },
      startCapture: async () => {
        started = true;
      },
      stopCapture: async () => undefined,
    });

    await publishControl(redis, {
      type: 'join',
      incidentId: '3f8a1c2e-0000-4000-8000-000000000041',
      channelId: null,
    });
    await waitFor(() => started);

    expect(announced).toEqual([]);
    loop.stop();
    await loop.done;
  }, 20000);

  it('survives a join it cannot serve and keeps consuming', async () => {
    await ensureControlGroup(redis, 'loop-3');
    const errors: unknown[] = [];
    const started: string[] = [];
    const first = '3f8a1c2e-0000-4000-8000-000000000042';
    const second = '3f8a1c2e-0000-4000-8000-000000000043';

    const loop = startControlLoop({
      redis: createRedis(),
      group: 'loop-3',
      consumer: 'c1',
      // A missing credential or an unknown provider throws here. On a long-lived
      // Fly process that must not end the loop — the next incident still needs it.
      startCapture: async (incidentId) => {
        if (incidentId === first) throw new Error('DEEPGRAM_API_KEY is required');
        started.push(incidentId);
      },
      stopCapture: async () => undefined,
      onError: (err) => errors.push(err),
    });

    await publishControl(redis, { type: 'join', incidentId: first, channelId: null });
    await waitFor(() => errors.length === 1);

    await publishControl(redis, { type: 'join', incidentId: second, channelId: null });
    await waitFor(() => started.includes(second));

    loop.stop();
    await loop.done;
  }, 20000);
});
