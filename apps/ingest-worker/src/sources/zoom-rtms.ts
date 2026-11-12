import { createHmac } from 'node:crypto';
import WebSocket from 'ws';
import { AsyncQueue, BYTES_PER_MS, type AudioSource, type PcmChunk } from '@clausetrace/shared';
import { createVadGate } from '../audio/vad.js';

/**
 * Zoom Realtime Media Streams, spoken directly rather than through Zoom's SDK: the SDK
 * ships for linux-x64 and darwin-arm64 only, and the protocol is two sockets and a
 * handful of JSON messages. Message numbers are RTMS_MESSAGE_TYPE from Zoom's docs.
 */
const MSG = {
  SIGNALING_HAND_SHAKE_REQ: 1,
  SIGNALING_HAND_SHAKE_RESP: 2,
  DATA_HAND_SHAKE_REQ: 3,
  DATA_HAND_SHAKE_RESP: 4,
  CLIENT_READY_ACK: 7,
  KEEP_ALIVE_REQ: 12,
  KEEP_ALIVE_RESP: 13,
  MEDIA_DATA_AUDIO: 14,
  STREAM_CLOSE_REQ: 21,
  STREAM_CLOSE_RESP: 22,
} as const;

/**
 * Raw L16 at 16 kHz, mono, one stream per participant (data_opt 2 = AUDIO_MULTI_STREAMS):
 * exactly the pipeline's own PCM, so nothing is resampled and every line is attributed.
 */
const AUDIO_PARAMS = { content_type: 2, sample_rate: 1, channel: 1, codec: 1, data_opt: 2, send_rate: 20 };

/** Zoom's handshake signature: hex HMAC-SHA256 of "clientId,meetingUuid,rtmsStreamId". */
export function rtmsSignature(
  clientId: string,
  clientSecret: string,
  meetingUuid: string,
  rtmsStreamId: string,
): string {
  return createHmac('sha256', clientSecret)
    .update(`${clientId},${meetingUuid},${rtmsStreamId}`)
    .digest('hex');
}

export interface ZoomRtmsOptions {
  clientId: string;
  clientSecret: string;
  meetingUuid: string;
  rtmsStreamId: string;
  /** From meeting.rtms_started; comma-separated when Zoom offers several. */
  serverUrls: string;
  /** Enable the RMS silence gate. Default true: silence is billed by the transcriber too. */
  vad?: boolean;
}

interface RtmsMessage {
  msg_type: number;
  status_code?: number;
  reason?: string;
  timestamp?: number;
  media_server?: { server_urls?: Record<string, string> };
  content?: { user_id?: number; user_name?: string; data?: string };
}

export class ZoomRtmsSource implements AudioSource {
  private stopper: (() => void) | null = null;

  constructor(private readonly opts: ZoomRtmsOptions) {}

  /** The meeting was closed on our side (the dashboard), not by Zoom. */
  stop(): void {
    this.stopper?.();
  }

  async *subscribe(meetingId: string): AsyncIterable<PcmChunk> {
    const { clientId, clientSecret, meetingUuid, rtmsStreamId } = this.opts;
    const signature = rtmsSignature(clientId, clientSecret, meetingUuid, rtmsStreamId);
    const out = new AsyncQueue<PcmChunk>();
    const gates = new Map<string, (pcm: Buffer, ms: number) => boolean>();
    const useVad = this.opts.vad ?? true;
    let media: WebSocket | null = null;
    let ended = false;

    const end = (err?: unknown) => {
      if (ended) return;
      ended = true;
      if (err === undefined) out.close();
      else out.fail(err);
    };
    this.stopper = () => end();
    const send = (ws: WebSocket, m: object) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
    };
    /** Both sockets get keep-alives; three unanswered and Zoom stops the stream. */
    const common = (ws: WebSocket, m: RtmsMessage): boolean => {
      if (m.msg_type === MSG.KEEP_ALIVE_REQ) {
        send(ws, { msg_type: MSG.KEEP_ALIVE_RESP, timestamp: m.timestamp });
        return true;
      }
      if (m.msg_type === MSG.STREAM_CLOSE_REQ) {
        send(ws, { msg_type: MSG.STREAM_CLOSE_RESP, rtms_stream_id: rtmsStreamId });
        end();
        return true;
      }
      return false;
    };
    const parse = (raw: WebSocket.RawData): RtmsMessage | null => {
      try {
        return JSON.parse(String(raw)) as RtmsMessage;
      } catch {
        return null;
      }
    };

    const signalingUrl = this.opts.serverUrls.split(',')[0]!.trim();
    const signaling = new WebSocket(signalingUrl);

    signaling.on('open', () =>
      send(signaling, {
        msg_type: MSG.SIGNALING_HAND_SHAKE_REQ,
        protocol_version: 1,
        sequence: 1,
        meeting_uuid: meetingUuid,
        rtms_stream_id: rtmsStreamId,
        signature,
      }),
    );
    signaling.on('message', (raw) => {
      const m = parse(raw);
      if (m === null || common(signaling, m)) return;
      if (m.msg_type !== MSG.SIGNALING_HAND_SHAKE_RESP) return;
      if (m.status_code !== 0) {
        end(new Error(`zoom refused the RTMS handshake: status ${m.status_code}${m.reason ? ` (${m.reason})` : ''}`));
        return;
      }
      const urls = m.media_server?.server_urls ?? {};
      const mediaUrl = urls.audio ?? urls.all;
      if (mediaUrl === undefined) {
        end(new Error('zoom offered no audio media server'));
        return;
      }
      openMedia(mediaUrl);
    });
    signaling.on('error', (err) => end(err));
    signaling.on('close', () => end());

    const openMedia = (url: string) => {
      const ws = new WebSocket(url);
      media = ws;
      ws.on('open', () =>
        send(ws, {
          msg_type: MSG.DATA_HAND_SHAKE_REQ,
          protocol_version: 1,
          sequence: 1,
          meeting_uuid: meetingUuid,
          rtms_stream_id: rtmsStreamId,
          signature,
          media_type: 1,
          payload_encryption: false,
          media_params: { audio: AUDIO_PARAMS },
        }),
      );
      ws.on('message', (raw) => {
        const m = parse(raw);
        if (m === null || common(ws, m)) return;
        if (m.msg_type === MSG.DATA_HAND_SHAKE_RESP) {
          if (m.status_code !== 0) {
            end(new Error(`zoom refused the media handshake: status ${m.status_code}`));
            return;
          }
          send(signaling, { msg_type: MSG.CLIENT_READY_ACK, rtms_stream_id: rtmsStreamId });
          return;
        }
        if (m.msg_type !== MSG.MEDIA_DATA_AUDIO || !m.content?.data) return;

        const speaker = m.content.user_name || `Participant ${m.content.user_id ?? '?'}`;
        const pcm = Buffer.from(m.content.data, 'base64');
        if (pcm.length === 0) return;
        // A gate per speaker: one person's silence must not clip someone still talking.
        let gate = gates.get(speaker);
        if (gate === undefined) {
          gate = createVadGate();
          gates.set(speaker, gate);
        }
        if (useVad && !gate(pcm, pcm.length / BYTES_PER_MS)) return;
        out.push({ meetingId, speaker, pcm: new Uint8Array(pcm), ts: new Date().toISOString() });
      });
      ws.on('error', (err) => end(err));
      ws.on('close', () => end());
    };

    try {
      yield* out;
    } finally {
      ended = true;
      signaling.close();
      (media as WebSocket | null)?.close();
    }
  }
}
