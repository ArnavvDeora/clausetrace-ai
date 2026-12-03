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
  attachDocument,
  uploadDocument,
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

  it('formats h:mm:ss', () => {
    expect(elapsedLabel(start, at(7, 5))).toBe('0:07:05');
  });

  it('formats past an hour', () => {
    expect(elapsedLabel(start, at(75))).toBe('1:15:00');
  });

  it('reads zero before any time has passed', () => {
    expect(elapsedLabel(start, at(0))).toBe('0:00:00');
  });

  it('does not go negative if a clock is skewed', () => {
    expect(elapsedLabel(start, at(-5))).toBe('0:00:00');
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

describe('meeting documents api', () => {
  it('attaches a document and returns the meeting’s list', async () => {
    const fn = vi.fn(async () => new Response(JSON.stringify({ documents: [{ id: 'd1' }] }), { status: 201 }));
    vi.stubGlobal('fetch', fn);
    const list = await attachDocument('http://api', 'm1', 'd1');
    expect(list).toEqual([{ id: 'd1' }]);
    expect(fn).toHaveBeenCalledWith('http://api/api/meetings/m1/documents', expect.objectContaining({ method: 'POST', body: JSON.stringify({ documentId: 'd1' }) }));
  });

  it('says why an attach was refused', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'too_many_documents', message: 'A meeting can have up to 10 documents.' }), { status: 409 })));
    await expect(attachDocument('http://api', 'm1', 'd1')).rejects.toThrow('A meeting can have up to 10 documents.');
  });

  it('sends the kind with an upload', async () => {
    const fn = vi.fn(async () => new Response(JSON.stringify({ document: { id: 'd1' } }), { status: 201 }));
    vi.stubGlobal('fetch', fn);
    await uploadDocument('http://api', 'o1', new File(['x'], 'a.md'), 'design');
    expect((fn.mock.calls[0] as unknown[])[0]).toBe('http://api/api/documents?name=a.md&orgId=o1&kind=design');
  });
});
