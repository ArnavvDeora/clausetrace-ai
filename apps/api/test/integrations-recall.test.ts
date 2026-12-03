import { describe, it, expect } from 'vitest';
import { createRecallClient, platformOfUrl, recallWebhookEvent } from '../src/integrations/recall.js';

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

    expect(await client.createBot({ meetingUrl: 'https://meet.google.com/a', botName: 'ClauseTrace', wsUrl: 'wss://x/recall/ws/m?token=t', meetingId: 'm-1' })).toEqual({ id: 'bot-9' });
    expect(calls[0]!.url).toBe('https://eu-central-1.recall.ai/api/v1/bot/');
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe('key');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      meeting_url: 'https://meet.google.com/a',
      bot_name: 'ClauseTrace',
      automatic_leave: {
        waiting_room_timeout: 600,
        noone_joined_timeout: 600,
        everyone_left_timeout: { timeout: 20, activate_after: null },
        silence_detection: { timeout: 600, activate_after: 300 },
      },
      metadata: { meeting_id: 'm-1' },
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
    for (const status of [404, 409]) {
      const gone = createRecallClient({ apiKey: 'key', fetchImpl: (async () => new Response('', { status })) as typeof fetch });
      await expect(gone.leaveCall('bot-1')).resolves.toBeUndefined();
    }
  });
});

describe('recallWebhookEvent', () => {
  it('reads the current (Svix) shape', () => {
    expect(
      recallWebhookEvent({
        event: 'bot.done',
        data: { data: { code: 'done', sub_code: null }, bot: { id: 'bot-1', metadata: { meeting_id: 'm-1' } } },
      }),
    ).toEqual({ name: 'bot.done', code: 'done', botId: 'bot-1', meetingId: 'm-1', ends: true });
  });

  it('reads the legacy status_change shape', () => {
    const e = recallWebhookEvent({ event: 'bot.status_change', data: { bot_id: 'bot-2', status: { code: 'call_ended' } } });
    expect(e).toMatchObject({ code: 'call_ended', botId: 'bot-2', meetingId: null, ends: true });
  });

  it('takes the code from the event name when the payload has none', () => {
    expect(recallWebhookEvent({ event: 'bot.fatal', data: { bot: { id: 'b' } } }).ends).toBe(true);
    expect(recallWebhookEvent({ event: 'bot.in_call_recording', data: { bot: { id: 'b' } } }).ends).toBe(false);
  });

  it('survives junk', () => {
    expect(recallWebhookEvent(null)).toMatchObject({ name: 'unknown', botId: null, ends: false });
  });
});
