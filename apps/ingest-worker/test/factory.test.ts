import { describe, it, expect } from 'vitest';
import { makeTranscriber, makeSource } from '../src/factory.js';
import { DeepgramTranscriber } from '../src/transcribers/deepgram.js';
import { StubTranscriber } from '../src/transcribers/stub.js';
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

  it('refuses to build Deepgram without an api key', async () => {
    await expect(makeTranscriber({ ASR_PROVIDER: 'deepgram' })).rejects.toThrow(
      /DEEPGRAM_API_KEY/,
    );
  });

  it('rejects an unknown provider instead of silently falling back', async () => {
    await expect(makeTranscriber({ ASR_PROVIDER: 'whisper-x' })).rejects.toThrow(/whisper-x/);
  });

  it('requires REPLAY_SCRIPT for the stub provider', async () => {
    await expect(makeTranscriber({})).rejects.toThrow(/REPLAY_SCRIPT/);
  });
});

describe('makeSource', () => {
  it('defaults to the wav replay source', () => {
    const s = makeSource({
      env: { REPLAY_WAV: 'fixtures/incident-checkout.wav' },
      incidentId: 'i1',
      channelId: null,
    });
    expect(s).toBeInstanceOf(WavReplaySource);
  });

  it('requires REPLAY_WAV for the wav source', () => {
    expect(() => makeSource({ env: {}, incidentId: 'i1', channelId: null })).toThrow(/REPLAY_WAV/);
  });

  it('requires a channelId for the discord source', () => {
    expect(() =>
      makeSource({ env: { AUDIO_SOURCE: 'discord' }, incidentId: 'i1', channelId: null }),
    ).toThrow(/channelId/);
  });

  it('requires a discord client for the discord source', () => {
    expect(() =>
      makeSource({ env: { AUDIO_SOURCE: 'discord' }, incidentId: 'i1', channelId: 'c1' }),
    ).toThrow(/discord client/i);
  });

  it('builds a DiscordVoiceSource when both are supplied', () => {
    const s = makeSource({
      env: { AUDIO_SOURCE: 'discord' },
      incidentId: 'i1',
      channelId: 'c1',
      discord: new FakeVoiceReceiver(),
    });
    expect(s).toBeInstanceOf(DiscordVoiceSource);
  });

  it('rejects an unknown source kind', () => {
    expect(() =>
      makeSource({ env: { AUDIO_SOURCE: 'zoom' }, incidentId: 'i1', channelId: 'c1' }),
    ).toThrow(/zoom/);
  });
});
