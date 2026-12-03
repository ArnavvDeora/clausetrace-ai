import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { matchMember, SpeakerAlias } from '../src/components/SpeakerAlias.js';
import { useSession, type Role } from '../src/session.js';
import type { TeamMember } from '../src/accountsApi.js';
import { json, stubApi } from './stubApi.js';

const API = 'http://api';
const PRIYA: TeamMember = {
  userId: 'u-p',
  orgId: 'o1',
  email: 'priya@acme.dev',
  name: 'Priya',
  role: 'member',
  aliases: ['PS'],
  joinedAt: '2026-12-01T00:00:00.000Z',
};

function signedInAs(role: Role, members: TeamMember[] | null = [PRIYA]): void {
  useSession.setState({
    status: 'user',
    apiUrl: API,
    role,
    user: { id: 'u-admin', email: 'ada@acme.dev', name: 'Ada' },
    team: { id: 'o1', name: 'Acme' },
    members,
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useSession.setState({ status: 'open', role: null, user: null, team: null, members: null });
});

describe('matchMember', () => {
  it('matches a name or an alias, ignoring case and surrounding spaces', () => {
    expect(matchMember(' priya ', [PRIYA])?.userId).toBe('u-p');
    expect(matchMember('ps', [PRIYA])?.userId).toBe('u-p');
    expect(matchMember('Speaker 2', [PRIYA])).toBeNull();
  });
});

describe('SpeakerAlias', () => {
  it('lets an Admin say who an unmatched speaker is, adding the name to that member’s aliases', async () => {
    const spy = stubApi({ 'PATCH /api/members/u-p': () => json({ ...PRIYA, aliases: ['PS', 'Speaker 2'] }) });
    signedInAs('admin');
    render(<SpeakerAlias speaker="Speaker 2" />);
    fireEvent.click(screen.getByRole('button', { name: 'Who is Speaker 2?' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'This is Priya' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Who is Speaker 2?' })).toBeNull());
    expect(JSON.parse(spy.mock.calls[0]![1]!.body as string)).toEqual({ aliases: ['PS', 'Speaker 2'] });
    expect(useSession.getState().members?.[0]?.aliases).toEqual(['PS', 'Speaker 2']);
  });

  it('offers nothing for a speaker who is already a member', () => {
    signedInAs('admin');
    render(<SpeakerAlias speaker="Priya" />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('offers nothing to a Member or a Viewer', () => {
    signedInAs('member');
    render(<SpeakerAlias speaker="Speaker 2" />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('offers nothing outside a signed-in account', () => {
    render(<SpeakerAlias speaker="Speaker 2" />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('loads the team the first time it is needed', async () => {
    stubApi({ 'GET /api/members': () => json([PRIYA]) });
    signedInAs('owner', null);
    render(<SpeakerAlias speaker="Speaker 2" />);
    expect(await screen.findByRole('button', { name: 'Who is Speaker 2?' })).toBeInTheDocument();
  });
});
