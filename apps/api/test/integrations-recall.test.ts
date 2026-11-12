import { describe, it, expect } from 'vitest';
import { createRecallClient, platformOfUrl } from '../src/integrations/recall.js';

describe('which call a link is for', () => {
  it('knows Meet, Teams and Zoom links', () => {
    expect(platformOfUrl('https://meet.google.com/abc-defg-hij')).toBe('google_meet');
    expect(platformOfUrl('https://teams.microsoft.com/l/meetup-join/19%3a')).toBe('teams');
    expect(platformOfUrl('https://teams.live.com/meet/9312')).toBe('teams');
    expect(platformOfUrl('https://us05web.zoom.us/j/8123?pwd=x')).toBe('zoom');
  });

  it('refuses anything else, including look-alikes and plain http', () => {
    expect(platformOfUrl('https://meet.google.com.evil.example/x')).toBeNull();
    expect(platformOfUrl('http://meet.google.com/abc')).toBeNull();
    expect(platformOfUrl('not a url')).toBeNull();
  });
});

describe('the Recall client', () => {
  it('asks for one audio stream per participant, sent to our websocket', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const client = createRecallClient({
      apiKey: 'key',
      baseUrl: 'https://eu-central-1.recall.ai',
      fetchImpl: (async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return new Response(JSON.stringify({ id: 'bot-9' }), { status: 201 });
      }) as typeof fetch,
    });

    expect(await client.createBot({ meetingUrl: 'https://meet.google.com/a', botName: 'ClauseTrace', wsUrl: 'wss://x/recall/ws/m?token=t' })).toEqual({ id: 'bot-9' });
    expect(calls[0]!.url).toBe('https://eu-central-1.recall.ai/api/v1/bot/');
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe('key');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      meeting_url: 'https://meet.google.com/a',
      bot_name: 'ClauseTrace',
      recording_config: {
        audio_separate_raw: {},
        realtime_endpoints: [{ type: 'websocket', url: 'wss://x/recall/ws/m?token=t', events: ['audio_separate_raw.data'] }],
      },
    });
  });

  it('says plainly when no bot is free', async () => {
    const client = createRecallClient({
      apiKey: 'key',
      fetchImpl: (async () => new Response('', { status: 507 })) as typeof fetch,
    });
    await expect(client.createBot({ meetingUrl: 'https://meet.google.com/a', botName: 'b', wsUrl: 'wss://x' })).rejects.toThrow(/no bot free/);
  });

  it('treats a bot that already left as gone, not as an error', async () => {
    const client = createRecallClient({
      apiKey: 'key',
      fetchImpl: (async () => new Response('', { status: 400 })) as typeof fetch,
    });
    await expect(client.leaveCall('bot-1')).resolves.toBeUndefined();
  });
});
