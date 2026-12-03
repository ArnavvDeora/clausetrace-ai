/**
 * Recall.ai sends a bot into a Google Meet or Teams call (Zoom too, as a fallback to
 * our direct Zoom stream) and streams each participant's audio to a WebSocket we name.
 * Transcription stays ours: Recall only carries the audio.
 */
export interface RecallClient {
  createBot(req: {
    meetingUrl: string;
    botName: string;
    wsUrl: string;
    /** Ours, carried in the bot's metadata and echoed back on every status webhook. */
    meetingId?: string;
  }): Promise<{ id: string }>;
  leaveCall(botId: string): Promise<void>;
}

export type MeetingPlatformKind = 'google_meet' | 'teams' | 'zoom';

/** Which call a pasted link is for, or null for a link no bot can join. */
export function platformOfUrl(raw: string): MeetingPlatformKind | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase();
  if (host === 'meet.google.com') return 'google_meet';
  if (host === 'teams.microsoft.com' || host === 'teams.live.com' || host.endsWith('.teams.microsoft.com')) {
    return 'teams';
  }
  if (host === 'zoom.us' || host.endsWith('.zoom.us')) return 'zoom';
  return null;
}

/**
 * When the bot leaves on its own, so a meeting ends even if nobody presses close.
 * Field names from Recall's "Automatic leaving behavior" docs (Create Bot →
 * automatic_leave), checked 2026-12-01. Seconds.
 */
export const AUTOMATIC_LEAVE = {
  /** Not admitted from the waiting room within 10 minutes. */
  waiting_room_timeout: 600,
  /** In the call, but nobody else ever joined, for 10 minutes. */
  noone_joined_timeout: 600,
  /**
   * Everyone else left: go after 20 s. Long enough to survive a reloaded tab, short enough that
   * the bot is gone when people come back (testers found it still in the call after a 2-minute break).
   */
  everyone_left_timeout: { timeout: 20, activate_after: null },
  /** Ten minutes of silence, once the call has run 5 minutes. */
  silence_detection: { timeout: 600, activate_after: 300 },
} as const;

const ENDING_CODES = new Set(['call_ended', 'done', 'fatal']);

export interface RecallWebhookEvent {
  name: string;
  /** The status code: 'call_ended', 'done', 'fatal', 'in_call_recording'… */
  code: string;
  botId: string | null;
  /** Our meeting id, from the bot's metadata, when present. */
  meetingId: string | null;
  /** The bot is out of the call. */
  ends: boolean;
}

/**
 * Reads a Recall status webhook in either shape: the current Svix one
 * ({event: "bot.done", data: {data: {code}, bot: {id, metadata}}}) or the legacy one
 * ({event: "bot.status_change", data: {bot_id, status: {code}}}).
 */
export function recallWebhookEvent(body: unknown): RecallWebhookEvent {
  const b = (body ?? {}) as {
    event?: unknown;
    data?: {
      data?: { code?: unknown };
      status?: { code?: unknown };
      bot?: { id?: unknown; metadata?: { meeting_id?: unknown } | null };
      bot_id?: unknown;
    };
  };
  const name = typeof b.event === 'string' ? b.event : 'unknown';
  const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
  const code =
    str(b.data?.data?.code) ??
    str(b.data?.status?.code) ??
    (name.startsWith('bot.') && name !== 'bot.status_change' ? name.slice(4) : 'unknown');
  const botId = str(b.data?.bot?.id) ?? str(b.data?.bot_id);
  const meetingId = str(b.data?.bot?.metadata?.meeting_id);
  return { name, code, botId, meetingId, ends: ENDING_CODES.has(code) };
}

export function createRecallClient(opts: {
  apiKey: string;
  /** Regions are separate deployments with separate keys: us-west-2, us-east-1, eu-central-1, ap-northeast-1. */
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}): RecallClient {
  const base = (opts.baseUrl ?? 'https://us-west-2.recall.ai').replace(/\/$/, '');
  const fetchImpl = opts.fetchImpl ?? fetch;
  const call = (path: string, body?: object) =>
    fetchImpl(`${base}${path}`, {
      method: 'POST',
      headers: { authorization: opts.apiKey, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(15_000),
    });

  return {
    async createBot({ meetingUrl, botName, wsUrl, meetingId }) {
      const res = await call('/api/v1/bot/', {
        meeting_url: meetingUrl,
        bot_name: botName,
        automatic_leave: AUTOMATIC_LEAVE,
        ...(meetingId ? { metadata: { meeting_id: meetingId } } : {}),
        recording_config: {
          // One audio stream per participant: every line keeps its speaker.
          audio_separate_raw: {},
          realtime_endpoints: [{ type: 'websocket', url: wsUrl, events: ['audio_separate_raw.data'] }],
        },
      });
      if (!res.ok) {
        // 507: Recall's pool of ready bots is empty for a moment; worth saying plainly.
        const detail = res.status === 507 ? 'no bot free right now, try again in a minute' : await res.text();
        throw new Error(`Recall refused the bot (${res.status}): ${detail.slice(0, 200)}`);
      }
      return { id: ((await res.json()) as { id: string }).id };
    },
    async leaveCall(botId) {
      const res = await call(`/api/v1/bot/${encodeURIComponent(botId)}/leave_call/`);
      // 400, 404, 409: the bot has already left or is gone. The outcome the caller wanted.
      if (!res.ok && ![400, 404, 409].includes(res.status)) throw new Error(`Recall refused leave_call (${res.status})`);
    },
  };
}
