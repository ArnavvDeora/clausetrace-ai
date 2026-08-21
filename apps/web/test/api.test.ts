import { describe, it, expect, afterEach, vi } from 'vitest';
import { fetchIncident, closeIncident, elapsedLabel } from '../src/api.js';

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

describe('fetchIncident', () => {
  it('returns the incident metadata', async () => {
    stubFetch({ status: 200, body: meta });
    const incident = await fetchIncident('http://api.test', 'i-1');
    expect(incident.title).toBe('Checkout failures');
  });

  it('calls the incident endpoint', async () => {
    const spy = stubFetch({ status: 200, body: meta });
    await fetchIncident('http://api.test', 'i-1');
    expect(spy).toHaveBeenCalledWith('http://api.test/api/incidents/i-1');
  });

  it('throws on a missing incident', async () => {
    stubFetch({ status: 404, body: { error: 'not_found' } });
    await expect(fetchIncident('http://api.test', 'nope')).rejects.toThrow(/404/);
  });
});

describe('closeIncident', () => {
  it('returns the mttr the api reports', async () => {
    stubFetch({ status: 200, body: { id: 'i-1', state: 'RESOLVED', mttrSeconds: 612 } });
    expect(await closeIncident('http://api.test', 'i-1')).toEqual({ mttrSeconds: 612 });
  });

  it('throws when the incident is already closed', async () => {
    stubFetch({ status: 409, body: { error: 'already_closed' } });
    await expect(closeIncident('http://api.test', 'i-1')).rejects.toThrow(/409/);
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
