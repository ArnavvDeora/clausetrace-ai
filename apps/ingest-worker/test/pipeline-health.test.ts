import { describe, it, expect, vi } from 'vitest';
import { AsyncQueue, type AudioSource, type AudioTranscriber, type PcmChunk, type TranscriptSegment } from '@clausetrace/shared';
import { runIngest } from '../src/pipeline.js';

const incidentId = '3f8a1c2e-0000-4000-8000-000000000030';

const source: AudioSource = {
  subscribe: () => {
    const queue = new AsyncQueue<PcmChunk>();
    queue.close();
    return queue;
  },
};

const segment: TranscriptSegment = {
  incidentId,
  externalId: 's1',
  speaker: 'Priya',
  text: 'checkout is down',
  isFinal: true,
  ts: '2026-08-10T10:00:00.000Z',
};

const working: AudioTranscriber = {
  // eslint-disable-next-line require-yield
  stream: async function* () {
    yield segment;
  },
};

const broken: AudioTranscriber = {
  stream: async function* () {
    throw new Error('deepgram socket closed');
  },
};

const redis = { xadd: vi.fn(async () => '1-0') } as never;

describe('runIngest — asr health', () => {
  it('reports nothing while transcription works', async () => {
    const reports: Array<{ status: string }> = [];
    const published = await runIngest({
      source,
      transcriber: working,
      redis,
      incidentId,
      onAsrHealth: async (r) => {
        reports.push(r);
      },
    });

    expect(published).toBe(1);
    expect(reports).toEqual([]);
  });

  it('reports DOWN when the transcriber dies', async () => {
    // A transcript that simply stops looks identical to a room that went quiet. That
    // is the failure worth being loud about (§5.4 level 4).
    const reports: Array<{ status: string; reason: string | null }> = [];

    await expect(
      runIngest({
        source,
        transcriber: broken,
        redis,
        incidentId,
        onAsrHealth: async (r) => {
          reports.push(r);
        },
      }),
    ).rejects.toThrow(/deepgram/);

    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ status: 'DOWN' });
    expect(reports[0]?.reason).toContain('deepgram');
  });

  it('still propagates the failure, so the caller is not told it succeeded', async () => {
    await expect(
      runIngest({ source, transcriber: broken, redis, incidentId }),
    ).rejects.toThrow();
  });

  it('does not require a health reporter', async () => {
    await expect(runIngest({ source, transcriber: working, redis, incidentId })).resolves.toBe(1);
  });
});
