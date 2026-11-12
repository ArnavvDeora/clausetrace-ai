import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  fetchMeeting,
  closeMeeting,
  elapsedLabel,
  setMeetingType,
  fetchSummary,
  askMemory,
  fetchOpenItems,
  markItemDone,
  setAgenda,
  startMeeting,
} from '../src/api.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch(response: { status: number; body: unknown }): ReturnType<typeof vi.fn> {
  const spy = vi.fn(
    async () =>
      new Response(JSON.stringify(response.body), {
        status: response.status,
        headers: { 'content-type': 'application/json' },
      }),
  );
  vi.stubGlobal('fetch', spy);
  return spy;
}

const meta = {
  id: 'i-1',
  title: 'Checkout failures',
  severity: 'SEV-1',
  state: 'DETECTED',
  createdAt: '2026-08-21T14:30:00.000Z',
};

describe('fetchMeeting', () => {
  it('returns the meeting metadata', async () => {
    stubFetch({ status: 200, body: meta });
    const meeting = await fetchMeeting('http://api.test', 'i-1');
    expect(meeting.title).toBe('Checkout failures');
  });

  it('calls the meeting endpoint', async () => {
    const spy = stubFetch({ status: 200, body: meta });
    await fetchMeeting('http://api.test', 'i-1');
    expect(spy).toHaveBeenCalledWith('http://api.test/api/meetings/i-1', { headers: {} });
  });

  it('throws on a missing meeting', async () => {
    stubFetch({ status: 404, body: { error: 'not_found' } });
    await expect(fetchMeeting('http://api.test', 'nope')).rejects.toThrow(/404/);
  });
});

describe('closeMeeting', () => {
  it('returns the mttr the api reports', async () => {
    stubFetch({ status: 200, body: { id: 'i-1', state: 'RESOLVED', mttrSeconds: 612 } });
    expect(await closeMeeting('http://api.test', 'i-1')).toEqual({ mttrSeconds: 612 });
  });

  it('throws when the meeting is already closed', async () => {
    stubFetch({ status: 409, body: { error: 'already_closed' } });
    await expect(closeMeeting('http://api.test', 'i-1')).rejects.toThrow(/409/);
  });
});

describe('elapsedLabel', () => {
  const start = '2026-08-21T14:30:00.000Z';
  const at = (mins: number, secs = 0): number => Date.parse(start) + mins * 60000 + secs * 1000;

  it('formats minutes and seconds', () => {
    expect(elapsedLabel(start, at(7, 5))).toBe('07:05');
  });

  it('formats past an hour', () => {
    expect(elapsedLabel(start, at(75))).toBe('1:15:00');
  });

  it('reads zero before any time has passed', () => {
    expect(elapsedLabel(start, at(0))).toBe('00:00');
  });

  it('does not go negative if a clock is skewed', () => {
    expect(elapsedLabel(start, at(-5))).toBe('00:00');
  });
});

describe('setMeetingType', () => {
  it('patches the type as JSON', async () => {
    const spy = stubFetch({ status: 200, body: { id: 'i-1', type: 'planning', typeSource: 'user' } });
    await setMeetingType('http://api.test', 'i-1', 'planning');
    expect(spy).toHaveBeenCalledWith('http://api.test/api/meetings/i-1/type', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'planning' }),
    });
  });

  it('throws when the api refuses', async () => {
    stubFetch({ status: 400, body: { error: 'invalid_body' } });
    await expect(setMeetingType('http://api.test', 'i-1', 'planning')).rejects.toThrow(/400/);
  });
});

describe('fetchSummary', () => {
  it('returns the summary once it exists', async () => {
    stubFetch({ status: 200, body: { playbook: 'planning', summary: 'Chose Postgres.' } });
    expect(await fetchSummary('http://api.test', 'i-1')).toMatchObject({ summary: 'Chose Postgres.' });
  });

  it('is null before the meeting has one, which is not an error', async () => {
    stubFetch({ status: 404, body: { error: 'not_found' } });
    expect(await fetchSummary('http://api.test', 'i-1')).toBeNull();
  });
});

describe('askMemory', () => {
  it('posts the question with the meeting it came from', async () => {
    const spy = stubFetch({ status: 200, body: { answer: 'Redis.', citations: [], answeredBy: 'llm' } });
    expect(await askMemory('http://api.test', { orgId: 'o', question: 'where?', meetingId: 'm' })).toMatchObject({ answer: 'Redis.' });
    expect(spy).toHaveBeenCalledWith('http://api.test/api/ask', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orgId: 'o', question: 'where?', meetingId: 'm' }),
    });
  });
});

describe('open items', () => {
  it('fetches the org’s open items', async () => {
    const spy = stubFetch({ status: 200, body: [] });
    expect(await fetchOpenItems('http://api.test', 'o')).toEqual([]);
    expect(spy).toHaveBeenCalledWith('http://api.test/api/action-items?orgId=o', { headers: {} });
  });

  it('marks an item done in the meeting that closed it', async () => {
    const spy = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', spy);
    await markItemDone('http://api.test', 'a1', 'm');
    expect(spy).toHaveBeenCalledWith('http://api.test/api/action-items/a1', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'done', meetingId: 'm' }),
    });
  });
});

describe('agenda', () => {
  it('replaces the agenda with a list of lines', async () => {
    const spy = stubFetch({ status: 200, body: { items: [] } });
    await setAgenda('http://api.test', 'm1', ['Session store', 'Rollout']);
    expect(spy).toHaveBeenCalledWith('http://api.test/api/meetings/m1/agenda', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ items: ['Session store', 'Rollout'] }),
    });
  });
});

describe('startMeeting', () => {
  it('returns the new meeting, or throws the api’s reason', async () => {
    stubFetch({ status: 201, body: { id: 'm-1' } });
    expect(await startMeeting('http://api.test', { orgId: 'o', title: 't', meetingUrl: 'https://meet.google.com/a' })).toBe('m-1');
    stubFetch({ status: 501, body: { error: 'recall_not_configured' } });
    await expect(startMeeting('http://api.test', { orgId: 'o', title: 't', meetingUrl: 'https://meet.google.com/a' })).rejects.toThrow('recall_not_configured');
  });
});
