import { describe, it, expect, beforeEach } from 'vitest';
import { hrefFor, navigate, parseRoute } from '../src/nav.js';
import { parseAgenda } from '../src/components/JoinCall.js';
import { whenLabel } from '../src/shell/Sidebar.js';

beforeEach(() => {
  window.history.pushState({}, '', '/');
});

describe('parseRoute', () => {
  it('reads each view from the address', () => {
    expect(parseRoute('')).toEqual({ view: 'home' });
    expect(parseRoute('?meeting=m-1')).toEqual({ view: 'meeting', meetingId: 'm-1' });
    expect(parseRoute('?graph=1&org=o')).toEqual({ view: 'graph' });
    expect(parseRoute('?view=documents')).toEqual({ view: 'documents' });
    expect(parseRoute('?view=insights&org=o')).toEqual({ view: 'insights' });
  });

  it('lets a meeting win over anything else in the address', () => {
    expect(parseRoute('?graph=1&meeting=m-1')).toEqual({ view: 'meeting', meetingId: 'm-1' });
  });
});

describe('hrefFor', () => {
  it('keeps the team, and nothing else, from the current address', () => {
    window.history.pushState({}, '', '/?org=o-1&meeting=old');
    expect(hrefFor({ view: 'graph' })).toBe('/?org=o-1&graph=1');
    expect(hrefFor({ view: 'home' })).toBe('/?org=o-1');
  });

  it('links to team insights, keeping the team', () => {
    window.history.pushState({}, '', '/?org=o-1&meeting=old');
    const href = hrefFor({ view: 'insights' });
    expect(href).toBe('/?org=o-1&view=insights');
    window.history.pushState({}, '', href);
    expect(parseRoute(window.location.search)).toEqual({ view: 'insights' });
  });

  it('is the bare root at home with no team', () => {
    expect(hrefFor({ view: 'home' })).toBe('/');
  });
});

describe('navigate', () => {
  it('changes the address without a reload', () => {
    navigate({ view: 'documents' });
    expect(window.location.search).toBe('?view=documents');
  });
});

describe('parseAgenda', () => {
  it('splits on semicolons and drops blanks', () => {
    expect(parseAgenda(' root cause ; ;rollback plan;')).toEqual(['root cause', 'rollback plan']);
  });

  it('keeps no more than the api accepts', () => {
    expect(parseAgenda(Array.from({ length: 20 }, (_, i) => `item ${i}`).join(';'))).toHaveLength(12);
  });
});

describe('whenLabel', () => {
  const now = new Date(2026, 10, 22, 12, 0);
  it('says today and yesterday in words', () => {
    expect(whenLabel(new Date(2026, 10, 22, 8, 12).toISOString(), now)).toMatch(/^Today, /);
    expect(whenLabel(new Date(2026, 10, 21, 14, 0).toISOString(), now)).toMatch(/^Yesterday, /);
    expect(whenLabel(new Date(2026, 10, 19, 10, 0).toISOString(), now)).not.toMatch(/Today|Yesterday/);
  });
});

describe('account routes', () => {
  it('reads invite and reset tokens from the fragment, and account views from the query', () => {
    expect(parseRoute('', '#invite=abc')).toEqual({ view: 'invite', token: 'abc' });
    expect(parseRoute('?meeting=m-1', '#reset=xyz')).toEqual({ view: 'setPassword', token: 'xyz' });
    expect(parseRoute('?view=signin')).toEqual({ view: 'signin' });
    expect(parseRoute('?view=team')).toEqual({ view: 'team' });
    expect(parseRoute('?view=profile')).toEqual({ view: 'profile' });
  });

  it('links to them', () => {
    expect(hrefFor({ view: 'team' })).toBe('/?view=team');
    expect(hrefFor({ view: 'profile' })).toBe('/?view=profile');
    expect(hrefFor({ view: 'signin' })).toBe('/?view=signin');
  });
});

describe('tasks route', () => {
  it('routes ?view=tasks to the Tasks page and back', () => {
    expect(parseRoute('?view=tasks')).toEqual({ view: 'tasks' });
    expect(hrefFor({ view: 'tasks' })).toBe('/?view=tasks');
  });

  it('leaves a #line= fragment out of the route', () => {
    expect(parseRoute('?meeting=abc', '#line=s7')).toEqual({ view: 'meeting', meetingId: 'abc' });
  });
});
