import type { AudioSource, AudioTranscriber } from '@clausetrace/shared';
import { DeepgramTranscriber } from './transcribers/deepgram.js';
import { StubTranscriber, loadScript } from './transcribers/stub.js';
import { FasterWhisperTranscriber } from './transcribers/faster-whisper.js';
import { loadKeyterms, mergeKeyterms } from './transcribers/keyterms.js';
import { WavReplaySource } from './sources/wav-replay.js';
import { DiscordVoiceSource } from './sources/discord-voice.js';
import type { VoiceReceiverPort } from './discord/ports.js';
import type { AudioPlatform } from '@clausetrace/bus';
import { ZoomRtmsSource } from './sources/zoom-rtms.js';
import type { RecallHub } from './sources/recall.js';

/**
 * DEEPGRAM_LANGUAGE=multi turns on Hinglish (Nova-3 code-switching), expecting Hindi
 * and English unless DEEPGRAM_LANGUAGE_HINTS names others. Unset: English, as before.
 */
export function deepgramLanguageFromEnv(env: NodeJS.ProcessEnv): { language?: string; languageHints?: string[] } {
  const language = (env.DEEPGRAM_LANGUAGE ?? '').trim();
  if (language === '') return {};
  if (language !== 'multi') return { language };
  const hints = (env.DEEPGRAM_LANGUAGE_HINTS ?? 'hi,en')
    .split(',')
    .map((h) => h.trim())
    .filter((h) => h !== '');
  return { language, languageHints: hints };
}

/** DEEPGRAM_KEYTERMS=off: an escape hatch if Deepgram refuses keyterm boosting for a language. */
export async function deepgramKeytermsFromEnv(
  env: NodeJS.ProcessEnv,
  team: string[] = [],
): Promise<string[]> {
  return env.DEEPGRAM_KEYTERMS === 'off' ? [] : mergeKeyterms(team, await loadKeyterms());
}

export async function makeTranscriber(
  env: NodeJS.ProcessEnv = process.env,
  /** The team's glossary from the api's join command, when it sent one. */
  teamKeyterms: string[] = [],
): Promise<AudioTranscriber> {
  const provider = env.ASR_PROVIDER ?? 'stub';

  if (provider === 'stub') {
    const scriptPath = env.REPLAY_SCRIPT;
    if (scriptPath === undefined) throw new Error('REPLAY_SCRIPT is required for ASR_PROVIDER=stub');
    return new StubTranscriber(await loadScript(scriptPath));
  }

  if (provider === 'deepgram') {
    const apiKey = env.DEEPGRAM_API_KEY;
    if (apiKey === undefined || apiKey === '') {
      throw new Error('DEEPGRAM_API_KEY is required for ASR_PROVIDER=deepgram');
    }
    return new DeepgramTranscriber({
      apiKey,
      keyterms: await deepgramKeytermsFromEnv(env, teamKeyterms),
      ...deepgramLanguageFromEnv(env),
    });
  }

  // §6's egress control: a local server, no credential, and nothing leaving the
  // deployment. Latency and interim results are the price, and it is the demo
  // fallback rather than the demo.
  if (provider === 'faster-whisper') {
    return new FasterWhisperTranscriber({
      ...(env.WHISPER_BASE_URL === undefined ? {} : { baseUrl: env.WHISPER_BASE_URL }),
      ...(env.WHISPER_MODEL === undefined ? {} : { model: env.WHISPER_MODEL }),
      ...(env.WHISPER_WINDOW_MS === undefined
        ? {}
        : { windowMs: Number(env.WHISPER_WINDOW_MS) }),
    });
  }

  throw new Error(`unknown ASR_PROVIDER: ${provider}`);
}

export interface MakeSourceOptions {
  env?: NodeJS.ProcessEnv;
  meetingId: string;
  channelId: string | null;
  /** Typed as the port, not the concrete client, so tests can supply a fake. */
  discord?: VoiceReceiverPort;
  /** Where this meeting is held, from the join command. Absent: the worker's AUDIO_SOURCE. */
  platform?: AudioPlatform;
  zoom?: { meetingUuid: string; rtmsStreamId: string; serverUrls: string };
  recall?: { hub: RecallHub; token: string };
}

export function makeSource(opts: MakeSourceOptions): AudioSource {
  const env = opts.env ?? process.env;

  if (opts.platform === 'zoom') {
    const clientId = env.ZOOM_CLIENT_ID;
    const clientSecret = env.ZOOM_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      throw new Error('ZOOM_CLIENT_ID and ZOOM_CLIENT_SECRET are required for a Zoom meeting');
    }
    if (opts.zoom === undefined) throw new Error('a Zoom meeting needs its RTMS stream details');
    return new ZoomRtmsSource({ clientId, clientSecret, ...opts.zoom });
  }

  if (opts.platform === 'recall') {
    if (opts.recall === undefined) throw new Error('a Recall meeting needs the hub and its token');
    opts.recall.hub.expect(opts.meetingId, opts.recall.token);
    return opts.recall.hub.source(opts.meetingId);
  }

  const kind = env.AUDIO_SOURCE ?? 'wav';

  if (kind === 'wav') {
    const filePath = env.REPLAY_WAV;
    if (filePath === undefined) throw new Error('REPLAY_WAV is required for AUDIO_SOURCE=wav');
    return new WavReplaySource({ filePath, speaker: null, realtime: true });
  }

  if (kind === 'discord') {
    if (opts.channelId === null) {
      throw new Error('channelId is required for AUDIO_SOURCE=discord');
    }
    if (opts.discord === undefined) {
      throw new Error('a discord client is required for AUDIO_SOURCE=discord');
    }
    return new DiscordVoiceSource({ receiver: opts.discord, channelId: opts.channelId });
  }

  throw new Error(`unknown AUDIO_SOURCE: ${kind}`);
}
