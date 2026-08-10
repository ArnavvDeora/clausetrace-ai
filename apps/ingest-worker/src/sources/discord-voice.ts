import {
  AsyncQueue,
  BYTES_PER_MS,
  discordPcmToPipelinePcm,
  type AudioSource,
  type PcmChunk,
} from '@clausetrace/shared';
import { createVadGate } from '../audio/vad.js';
import type { VoiceReceiverPort } from '../discord/ports.js';

export const CONSENT_TEXT = '🔴 ClauseTrace is recording and transcribing this channel.';

export interface DiscordVoiceOptions {
  receiver: VoiceReceiverPort;
  channelId: string;
  /** Enable the RMS silence gate. Default true. */
  vad?: boolean;
}

export class DiscordVoiceSource implements AudioSource {
  constructor(private readonly opts: DiscordVoiceOptions) {}

  async *subscribe(incidentId: string): AsyncIterable<PcmChunk> {
    const out = new AsyncQueue<PcmChunk>();
    const useVad = this.opts.vad ?? true;

    const pump = (async () => {
      try {
        await this.opts.receiver.join(this.opts.channelId);

        const perSpeaker: Array<Promise<void>> = [];
        for await (const speaker of this.opts.receiver.speakers()) {
          // Each speaker gets its own gate: one person's silence must not
          // close the gate on someone who is still talking.
          const gate = createVadGate();
          perSpeaker.push(
            (async () => {
              for await (const stereo of speaker.pcm) {
                const pcm = discordPcmToPipelinePcm(stereo);
                if (pcm.length === 0) continue;
                const chunkMs = pcm.length / BYTES_PER_MS;
                if (useVad && !gate(pcm, chunkMs)) continue;
                out.push({
                  incidentId,
                  speaker: speaker.displayName,
                  pcm: new Uint8Array(pcm),
                  ts: new Date().toISOString(),
                });
              }
            })(),
          );
        }
        await Promise.all(perSpeaker);
      } catch (err) {
        out.fail(err);
      } finally {
        out.close();
      }
    })();

    try {
      yield* out;
    } finally {
      // Leave immediately, but do NOT await the pump: it is blocked on
      // receiver.speakers(), which may never close if the caller stopped
      // consuming first. Awaiting here would deadlock.
      await this.opts.receiver.leave();
      void pump.catch(() => undefined);
    }
  }
}
