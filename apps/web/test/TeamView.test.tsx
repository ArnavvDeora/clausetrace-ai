import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { TeamView } from '../src/views/TeamView.js';
import { useSession, type Role } from '../src/session.js';
import type { TeamMember } from '../src/accountsApi.js';
import { json, stubApi } from './stubApi.js';

const API = 'http://api';
const OWNER: TeamMember = { userId: 'u-owner', orgId: 'o1', email: 'olive@acme.dev', name: 'Olive', role: 'owner', aliases: [], joinedAt: '2026-12-01T00:00:00.000Z' };
const MEMBER: TeamMember = { userId: 'u-mem', orgId: 'o1', email: 'mo@acme.dev', name: 'Mo', role: 'member', aliases: ['Speaker 2'], joinedAt: '2026-12-02T00:00:00.000Z' };

function signedInAs(role: Role): void {
  useSession.setState({
    status: 'user',
    apiUrl: API,
    role,
    user: { id: role === 'owner' ? 'u-owner' : 'u-admin', email: 'x@acme.dev', name: 'X' },
    team: { id: 'o1', name: 'Acme' },
    members: null,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  useSession.setState({ status: 'open', role: null, team: null, user: null, members: null });
});

describe('TeamView', () => {
  it('is closed to Members and Viewers', () => {
    signedInAs('member');
    render(<TeamView apiUrl={API} />);
    expect(screen.getByText('Only Owners and Admins can manage the team.')).toBeInTheDocument();
  });

  it('lists members and creates an invite link that is shown once', async () => {
    let invites: unknown[] = [];
    const spy = stubApi({
      'GET /api/members': () => json([OWNER, MEMBER]),
      'GET /api/invites': () => json(invites),
      'POST /api/invites': () => {
        invites = [{ id: 'i1', email: 'nia@acme.dev', role: 'viewer', invitedBy: 'X', createdAt: '2026-12-02T00:00:00.000Z', expiresAt: '2026-12-09T00:00:00.000Z' }];
        return json({ id: 'i1', link: 'http://web/#invite=tok', expiresAt: '2026-12-09T00:00:00.000Z' }, 201);
      },
    });
    signedInAs('admin');
    render(<TeamView apiUrl={API} />);
    expect(await screen.findByText('mo@acme.dev')).toBeInTheDocument();
    expect(screen.getByLabelText('Aliases for Mo')).toHaveValue('Speaker 2');

    fireEvent.change(screen.getByLabelText('Invite email'), { target: { value: 'nia@acme.dev' } });
    fireEvent.change(screen.getByLabelText('Invite role'), { target: { value: 'viewer' } });
    fireEvent.click(screen.getByRole('button', { name: /create invite link/i }));
    expect(await screen.findByTestId('invite-link')).toHaveTextContent('http://web/#invite=tok');
    const post = spy.mock.calls.find(([, init]) => init?.method === 'POST')!;
    expect(JSON.parse(post[1]!.body as string)).toEqual({ email: 'nia@acme.dev', role: 'viewer' });
  });

  it('does not offer Owner to an Admin, and locks an Owner’s row', async () => {
    stubApi({ 'GET /api/members': () => json([OWNER, MEMBER]), 'GET /api/invites': () => json([]) });
    signedInAs('admin');
    render(<TeamView apiUrl={API} />);
    const memberRole = await screen.findByLabelText('Role for Mo');
    expect(within(memberRole).queryByRole('option', { name: 'Owner' })).toBeNull();
    expect(screen.getByLabelText('Role for Olive')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Remove Olive' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Remove Olive' })).toHaveAttribute('title', 'Only an Owner can change an Owner.');
  });

  it('shows the api’s reason when a change is refused', async () => {
    stubApi({
      'GET /api/members': () => json([OWNER, MEMBER]),
      'GET /api/invites': () => json([]),
      'PATCH /api/members/u-owner': () =>
        json({ error: 'last_owner', reason: 'A team needs at least one Owner. Make someone else Owner first.' }, 409),
    });
    signedInAs('owner');
    render(<TeamView apiUrl={API} />);
    fireEvent.change(await screen.findByLabelText('Role for Olive'), { target: { value: 'admin' } });
    expect(await screen.findByRole('alert')).toHaveTextContent('A team needs at least one Owner.');
  });

  it('shows the api’s message when a reset link is refused for a multi-team account', async () => {
    stubApi({
      'GET /api/members': () => json([OWNER, MEMBER]),
      'GET /api/invites': () => json([]),
      'POST /api/members/u-mem/reset-link': () =>
        json({ error: 'multi_team_account', message: 'This person belongs to another team too, so only they can change their password.' }, 409),
    });
    signedInAs('admin');
    render(<TeamView apiUrl={API} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reset link for Mo' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('belongs to another team too');
  });

  it('lets the Owner rename the team', async () => {
    stubApi({
      'GET /api/members': () => json([OWNER]),
      'GET /api/invites': () => json([]),
      'PATCH /api/team': () => json({ id: 'o1', name: 'Acme Ops' }),
    });
    signedInAs('owner');
    render(<TeamView apiUrl={API} />);
    fireEvent.change(screen.getByLabelText('Team name'), { target: { value: 'Acme Ops' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename team' }));
    await waitFor(() => expect(useSession.getState().team?.name).toBe('Acme Ops'));
  });

  it('says so when copying fails, instead of throwing or staying silent', async () => {
    stubApi({
      'GET /api/members': () => json([OWNER, MEMBER]),
      'GET /api/invites': () => json([]),
      'POST /api/members/u-mem/reset-link': () => json({ link: 'http://web/#reset=tok', expiresAt: '2026-12-03T00:00:00.000Z' }, 201),
    });
    signedInAs('admin');
    render(<TeamView apiUrl={API} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reset link for Mo' }));
    await screen.findByTestId('reset-link');

    // No clipboard at all (an insecure origin).
    vi.stubGlobal('navigator', { ...navigator, clipboard: undefined });
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(await screen.findByText('Copy failed — select the link and copy it')).toBeInTheDocument();

    // A clipboard that refuses.
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: () => Promise.reject(new Error('denied')) } });
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(await screen.findByText('Copy failed — select the link and copy it')).toBeInTheDocument();

    // And a working one recovers.
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: () => Promise.resolve() } });
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
    expect(screen.queryByText('Copy failed — select the link and copy it')).toBeNull();
  });

  it('asks before making someone an Owner, and cancelling leaves the role alone', async () => {
    const spy = stubApi({ 'GET /api/members': () => json([OWNER, MEMBER]), 'GET /api/invites': () => json([]), 'PATCH /api/members/u-mem': () => json({ ...MEMBER, role: 'owner' }) });
    const confirm = vi.fn(() => false);
    vi.stubGlobal('confirm', confirm);
    signedInAs('owner');
    render(<TeamView apiUrl={API} />);
    const select = await screen.findByLabelText('Role for Mo');
    fireEvent.change(select, { target: { value: 'owner' } });
    expect(confirm).toHaveBeenCalledWith('Make Mo an Owner? Owners have full control of the team.');
    expect(spy.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
    expect(select).toHaveValue('member');

    confirm.mockReturnValue(true);
    fireEvent.change(select, { target: { value: 'owner' } });
    await waitFor(() => expect(spy.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(true));
  });

  it('does not ask when the new role is not Owner', async () => {
    stubApi({ 'GET /api/members': () => json([OWNER, MEMBER]), 'GET /api/invites': () => json([]), 'PATCH /api/members/u-mem': () => json({ ...MEMBER, role: 'viewer' }) });
    const confirm = vi.fn(() => false);
    vi.stubGlobal('confirm', confirm);
    signedInAs('owner');
    render(<TeamView apiUrl={API} />);
    fireEvent.change(await screen.findByLabelText('Role for Mo'), { target: { value: 'viewer' } });
    await waitFor(() => expect(confirm).not.toHaveBeenCalled());
  });

  it('refreshes who you are after changing your own role', async () => {
    const me = { user: { id: 'u-owner', email: 'olive@acme.dev', name: 'Olive' }, team: { id: 'o1', name: 'Acme' }, role: 'admin', aliases: [] };
    const spy = stubApi({
      'GET /api/members': () => json([OWNER, { ...MEMBER, role: 'owner' }]),
      'GET /api/invites': () => json([]),
      'PATCH /api/members/u-owner': () => json({ ...OWNER, role: 'admin' }),
      'GET /api/auth/me': () => json(me),
    });
    useSession.setState({ status: 'user', apiUrl: API, role: 'owner', user: me.user, team: me.team, members: null });
    render(<TeamView apiUrl={API} />);
    fireEvent.change(await screen.findByLabelText('Role for Olive'), { target: { value: 'admin' } });
    await waitFor(() => expect(useSession.getState().role).toBe('admin'));
    expect(spy.mock.calls.some(([url]) => String(url).endsWith('/api/auth/me'))).toBe(true);
  });
});
