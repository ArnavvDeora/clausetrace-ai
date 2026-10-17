import { describe, it, expect } from 'vitest';
import { HttpMeetingsApi } from '../src/bot/meetings-api.js';

type Call = { url: string; init: RequestInit };

function fakeFetch(responses: Array<{ status: number; body?: unknown }>) {
  const calls: Call[] = [];
  const impl = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const r = responses.shift() ?? { status: 500 };
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status });
  }) as typeof fetch;
  return { calls, impl };
}

const ORG = '11111111-1111-4111-8111-111111111111';

describe('HttpMeetingsApi', () => {
  it('opens a meeting bound to the voice channel', async () => {
    const f = fakeFetch([{ status: 201, body: { id: 'm1' } }]);
    const api = new HttpMeetingsApi({ apiUrl: 'http://api', orgId: ORG, token: 't', fetchImpl: f.impl });

    expect(await api.open({ title: 'Standup', channelId: 'v1' })).toBe('m1');
    expect(f.calls[0]!.url).toBe('http://api/api/meetings');
    expect(JSON.parse(String(f.calls[0]!.init.body))).toEqual({
      orgId: ORG,
      title: 'Standup',
      severity: 'SEV-3',
      channelId: 'v1',
    });
    expect((f.calls[0]!.init.headers as Record<string, string>).authorization).toBe('Bearer t');
  });

  it('asks the api for a viewer link token', async () => {
    const f = fakeFetch([{ status: 201, body: { token: 'v', expiresAt: '2026-11-16T00:00:00.000Z' } }]);
    const api = new HttpMeetingsApi({ apiUrl: 'http://api', orgId: ORG, token: 't', fetchImpl: f.impl });

    expect(await api.link()).toEqual({ token: 'v', expiresAt: '2026-11-16T00:00:00.000Z' });
    expect(f.calls[0]!.url).toBe('http://api/api/links');
    expect(f.calls[0]!.init.method).toBe('POST');
  });

  it('has no link token when auth is off', async () => {
    const f = fakeFetch([{ status: 501 }]);
    const api = new HttpMeetingsApi({ apiUrl: 'http://api', orgId: ORG, fetchImpl: f.impl });
    expect(await api.link()).toBeNull();
  });

  it('throws with the status when the api refuses to open', async () => {
    const f = fakeFetch([{ status: 500 }]);
    const api = new HttpMeetingsApi({ apiUrl: 'http://api', orgId: ORG, fetchImpl: f.impl });
    await expect(api.open({ title: 'x', channelId: 'v1' })).rejects.toThrow('500');
  });

  it('treats an already-closed meeting as closed', async () => {
    const f = fakeFetch([{ status: 409 }]);
    const api = new HttpMeetingsApi({ apiUrl: 'http://api', orgId: ORG, fetchImpl: f.impl });
    await expect(api.close('m1')).resolves.toBeUndefined();
    expect(f.calls[0]!.url).toBe('http://api/api/meetings/m1/close');
  });

  it('reports open only while closedAt is null', async () => {
    const f = fakeFetch([
      { status: 200, body: { closedAt: null } },
      { status: 200, body: { closedAt: '2026-10-15T10:00:00.000Z' } },
      { status: 404 },
    ]);
    const api = new HttpMeetingsApi({ apiUrl: 'http://api', orgId: ORG, fetchImpl: f.impl });
    expect(await api.isOpen('m1')).toBe(true);
    expect(await api.isOpen('m1')).toBe(false);
    expect(await api.isOpen('m1')).toBe(false);
  });
});

describe('HttpMeetingsApi — memory', () => {
  it('asks with the org and the meeting the question came from', async () => {
    const f = fakeFetch([{ status: 200, body: { answer: 'Redis.', citations: [] } }]);
    const api = new HttpMeetingsApi({ apiUrl: 'http://api', orgId: ORG, fetchImpl: f.impl });
    expect(await api.ask('where?', 'm1')).toEqual({ answer: 'Redis.', citations: [] });
    expect(f.calls[0]!.url).toBe('http://api/api/ask');
    expect(JSON.parse(String(f.calls[0]!.init.body))).toEqual({ orgId: ORG, question: 'where?', meetingId: 'm1' });
  });

  it('reads the org’s open items, and treats a refusal as none', async () => {
    const f = fakeFetch([{ status: 200, body: [{ text: 'x', owner: null, meetingTitle: 'y' }] }, { status: 500 }]);
    const api = new HttpMeetingsApi({ apiUrl: 'http://api', orgId: ORG, fetchImpl: f.impl });
    expect(await api.openItems()).toHaveLength(1);
    expect(f.calls[0]!.url).toBe(`http://api/api/action-items?orgId=${ORG}`);
    expect(await api.openItems()).toEqual([]);
  });

  it('posts a summary when there is one, an incident’s post-mortem otherwise, nothing until then', async () => {
    const f = fakeFetch([
      { status: 200, body: { summary: 'Chose Redis.' } },
      { status: 404 },
      { status: 200, body: { summary: 'Checkout failed.', resolution: 'Rolled back.' } },
      { status: 404 },
      { status: 404 },
    ]);
    const api = new HttpMeetingsApi({ apiUrl: 'http://api', orgId: ORG, fetchImpl: f.impl });
    expect(await api.closingText('m1')).toBe('Chose Redis.');
    expect(await api.closingText('m2')).toBe('Checkout failed. Rolled back.');
    expect(await api.closingText('m3')).toBeNull();
  });
});
