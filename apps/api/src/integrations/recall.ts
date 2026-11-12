/**
 * Recall.ai sends a bot into a Google Meet or Teams call (Zoom too, as a fallback to
 * our direct Zoom stream) and streams each participant's audio to a WebSocket we name.
 * Transcription stays ours: Recall only carries the audio.
 */
export interface RecallClient {
  createBot(req: { meetingUrl: string; botName: string; wsUrl: string }): Promise<{ id: string }>;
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
    async createBot({ meetingUrl, botName, wsUrl }) {
      const res = await call('/api/v1/bot/', {
        meeting_url: meetingUrl,
        bot_name: botName,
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
      // 400: the bot has already left. The outcome the caller wanted.
      if (!res.ok && res.status !== 400) throw new Error(`Recall refused leave_call (${res.status})`);
    },
  };
}
