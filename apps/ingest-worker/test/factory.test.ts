import { describe, it, expect } from 'vitest';
import { makeTranscriber, makeSource, deepgramLanguageFromEnv, deepgramKeytermsFromEnv } from '../src/factory.js';
import { ZoomRtmsSource } from '../src/sources/zoom-rtms.js';
import { DeepgramTranscriber } from '../src/transcribers/deepgram.js';
import { StubTranscriber } from '../src/transcribers/stub.js';
import { FasterWhisperTranscriber } from '../src/transcribers/faster-whisper.js';
import { WavReplaySource } from '../src/sources/wav-replay.js';
import { DiscordVoiceSource } from '../src/sources/discord-voice.js';
import { FakeVoiceReceiver } from './fakes/discord.js';

describe('makeTranscriber', () => {
  it('defaults to the stub transcriber', async () => {
    const t = await makeTranscriber({ REPLAY_SCRIPT: 'fixtures/incident-checkout.script.json' });
    expect(t).toBeInstanceOf(StubTranscriber);
  });

  it('builds a Deepgram transcriber when asked', async () => {
    const t = await makeTranscriber({ ASR_PROVIDER: 'deepgram', DEEPGRAM_API_KEY: 'k' });
    expect(t).toBeInstanceOf(DeepgramTranscriber);
  });

  it('reads the Deepgram language settings from the environment', () => {
    expect(deepgramLanguageFromEnv({})).toEqual({});
    expect(deepgramLanguageFromEnv({ DEEPGRAM_LANGUAGE: 'multi' })).toEqual({
      language: 'multi',
      languageHints: ['hi', 'en'],
    });
    expect(
      deepgramLanguageFromEnv({ DEEPGRAM_LANGUAGE: 'multi', DEEPGRAM_LANGUAGE_HINTS: ' en , ta ' }),
    ).toEqual({ language: 'multi', languageHints: ['en', 'ta'] });
    expect(deepgramLanguageFromEnv({ DEEPGRAM_LANGUAGE: 'hi' })).toEqual({ language: 'hi' });
    expect(deepgramLanguageFromEnv({ DEEPGRAM_LANGUAGE: ' ' })).toEqual({});
  });

  it('can switch keyterm boosting off, in case Deepgram refuses it for a language', async () => {
    expect(await deepgramKeytermsFromEnv({ DEEPGRAM_KEYTERMS: 'off' })).toEqual([]);
    expect((await deepgramKeytermsFromEnv({})).length).toBeGreaterThan(0);
  });

  it('refuses to build Deepgram without an api key', async () => {
    await expect(makeTranscriber({ ASR_PROVIDER: 'deepgram' })).rejects.toThrow(
      /DEEPGRAM_API_KEY/,
    );
  });

  it('builds a local faster-whisper transcriber when asked', async () => {
    const t = await makeTranscriber({ ASR_PROVIDER: 'faster-whisper' });
    expect(t).toBeInstanceOf(FasterWhisperTranscriber);
  });

  it('needs no credential for the local provider', async () => {
    // Acceptance criterion 10: the on-prem build must not require a hosted key, and
    // must not refuse to start for the want of one it never uses.
    await expect(makeTranscriber({ ASR_PROVIDER: 'faster-whisper' })).resolves.toBeDefined();
  });

  it('points the local transcriber at loopback by default', async () => {
    // §6 claims no meeting content leaves the deployment. That claim is about where
    // the bytes go, so it is a test rather than a paragraph.
    const t = (await makeTranscriber({
      ASR_PROVIDER: 'faster-whisper',
    })) as FasterWhisperTranscriber;
    expect(t.baseUrl).toMatch(/^http:\/\/(127\.0\.0\.1|localhost):/);
  });

  it('rejects an unknown provider instead of silently falling back', async () => {
    await expect(makeTranscriber({ ASR_PROVIDER: 'whisper-x' })).rejects.toThrow(/whisper-x/);
  });

  it('requires REPLAY_SCRIPT for the stub provider', async () => {
    await expect(makeTranscriber({})).rejects.toThrow(/REPLAY_SCRIPT/);
  });
});

describe('makeSource: meetings held elsewhere', () => {
  const zoom = { meetingUuid: 'u==', rtmsStreamId: 's1', serverUrls: 'wss://zoom.example' };

  it('listens to Zoom directly when the meeting is on Zoom', () => {
    const s = makeSource({
      env: { ZOOM_CLIENT_ID: 'id', ZOOM_CLIENT_SECRET: 'secret' },
      meetingId: 'i1',
      channelId: null,
      platform: 'zoom',
      zoom,
    });
    expect(s).toBeInstanceOf(ZoomRtmsSource);
  });

  it('needs the Zoom app’s credentials and the stream’s details', () => {
    expect(() =>
      makeSource({ env: {}, meetingId: 'i1', channelId: null, platform: 'zoom', zoom }),
    ).toThrow(/ZOOM_CLIENT_ID/);
    expect(() =>
      makeSource({
        env: { ZOOM_CLIENT_ID: 'id', ZOOM_CLIENT_SECRET: 'secret' },
        meetingId: 'i1',
        channelId: null,
        platform: 'zoom',
      }),
    ).toThrow(/rtms/i);
  });

  it('waits for Recall’s bot when the meeting is on Meet or Teams', () => {
    const expected: Array<[string, string]> = [];
    const source = { subscribe: async function* () {} };
    const hub = {
      port: 0,
      expect: (m: string, t: string) => void expected.push([m, t]),
      source: () => source,
      end: () => undefined,
      close: async () => undefined,
    };
    const s = makeSource({
      env: {},
      meetingId: 'i1',
      channelId: null,
      platform: 'recall',
      recall: { hub, token: 'a-token-of-at-least-sixteen' },
    });
    expect(s).toBe(source);
    expect(expected).toEqual([['i1', 'a-token-of-at-least-sixteen']]);
  });
});

describe('makeSource', () => {
  it('defaults to the wav replay source', () => {
    const s = makeSource({
      env: { REPLAY_WAV: 'fixtures/incident-checkout.wav' },
      meetingId: 'i1',
      channelId: null,
    });
    expect(s).toBeInstanceOf(WavReplaySource);
  });

  it('requires REPLAY_WAV for the wav source', () => {
    expect(() => makeSource({ env: {}, meetingId: 'i1', channelId: null })).toThrow(/REPLAY_WAV/);
  });

  it('requires a channelId for the discord source', () => {
    expect(() =>
      makeSource({ env: { AUDIO_SOURCE: 'discord' }, meetingId: 'i1', channelId: null }),
    ).toThrow(/channelId/);
  });

  it('requires a discord client for the discord source', () => {
    expect(() =>
      makeSource({ env: { AUDIO_SOURCE: 'discord' }, meetingId: 'i1', channelId: 'c1' }),
    ).toThrow(/discord client/i);
  });

  it('builds a DiscordVoiceSource when both are supplied', () => {
    const s = makeSource({
      env: { AUDIO_SOURCE: 'discord' },
      meetingId: 'i1',
      channelId: 'c1',
      discord: new FakeVoiceReceiver(),
    });
    expect(s).toBeInstanceOf(DiscordVoiceSource);
  });

  it('rejects an unknown source kind', () => {
    expect(() =>
      makeSource({ env: { AUDIO_SOURCE: 'zoom' }, meetingId: 'i1', channelId: 'c1' }),
    ).toThrow(/zoom/);
  });
});
