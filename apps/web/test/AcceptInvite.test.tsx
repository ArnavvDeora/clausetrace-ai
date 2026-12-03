import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AcceptInvite } from '../src/views/AcceptInvite.js';
import { useSession } from '../src/session.js';
import { authToken, setToken } from '../src/auth.js';
import { json, stubApi } from './stubApi.js';

const API = 'http://api';
const INVITE = { team: 'Acme', role: 'member', email: 'nia@acme.dev', expiresAt: '2026-12-09T00:00:00.000Z' };
const session = (role: string, token: string) => ({
  token,
  user: { id: 'u2', email: 'nia@acme.dev', name: 'Nia' },
  team: { id: 'o1', name: 'Acme' },
  role,
  aliases: [],
});

beforeEach(() => {
  setToken(null);
  useSession.setState({ status: 'signedOut', apiUrl: API, notice: null, role: null });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function fill(name: string, password: string, confirm: string, button: string): void {
  fireEvent.change(screen.getByLabelText('Your name'), { target: { value: name } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: password } });
  fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: confirm } });
  fireEvent.click(screen.getByRole('button', { name: button }));
}

describe('AcceptInvite (invite)', () => {
  it('names the team and role, then joins and signs in', async () => {
    const spy = stubApi({
      'POST /api/invites/lookup': () => json(INVITE),
      'POST /api/invites/accept': () => json(session('member', 't-2')),
    });
    render(<AcceptInvite apiUrl={API} token="tok-1" mode="invite" />);
    expect(await screen.findByRole('heading', { name: 'Join Acme' })).toBeInTheDocument();
    expect(screen.getByText(/invited as Member/)).toHaveTextContent('nia@acme.dev');
    fill('Nia', 'correct-horse-battery', 'correct-horse-battery', 'Join team');
    await waitFor(() => expect(useSession.getState().status).toBe('user'));
    expect(authToken()).toBe('t-2');
    expect(JSON.parse((spy.mock.calls[1]![1] as RequestInit).body as string)).toEqual({
      token: 'tok-1',
      name: 'Nia',
      password: 'correct-horse-battery',
    });
    // The token rides in the body, never the path: the reverse proxy logs paths.
    for (const call of spy.mock.calls) expect(String(call[0])).not.toContain('tok-1');
  });

  it('says to ask the admin for a new link when the invite is gone', async () => {
    stubApi({ 'POST /api/invites/lookup': () => json({ error: 'invite_invalid', message: 'gone' }, 410) });
    render(<AcceptInvite apiUrl={API} token="old" mode="invite" />);
    expect(await screen.findByRole('heading', { name: 'This link no longer works' })).toBeInTheDocument();
    expect(screen.getByText(/ask your admin for a new link/i)).toBeInTheDocument();
  });

  it('shows the api’s reason when joining is refused', async () => {
    stubApi({
      'POST /api/invites/lookup': () => json(INVITE),
      'POST /api/invites/accept': () =>
        json({ error: 'wrong_password', message: 'This email already has a ClauseTrace account. Use its password to join.' }, 403),
    });
    render(<AcceptInvite apiUrl={API} token="tok-1" mode="invite" />);
    await screen.findByRole('heading', { name: 'Join Acme' });
    fill('Nia', 'correct-horse-battery', 'correct-horse-battery', 'Join team');
    expect(await screen.findByRole('alert')).toHaveTextContent('Use its password to join.');
    expect(useSession.getState().status).toBe('signedOut');
  });

  it('checks length and match before sending anything', async () => {
    const spy = stubApi({ 'POST /api/invites/lookup': () => json(INVITE) });
    render(<AcceptInvite apiUrl={API} token="tok-1" mode="invite" />);
    await screen.findByRole('heading', { name: 'Join Acme' });
    fill('Nia', 'short', 'short', 'Join team');
    expect(screen.getByRole('alert')).toHaveTextContent('Use at least 10 characters.');
    fill('Nia', 'correct-horse-battery', 'correct-horse-batterz', 'Join team');
    expect(screen.getByRole('alert')).toHaveTextContent("The passwords don't match.");
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe('AcceptInvite (hygiene)', () => {
  it('takes the token out of the address bar once it has it', async () => {
    window.history.pushState({}, '', '/#invite=tok-1');
    stubApi({ 'POST /api/invites/lookup': () => json(INVITE) });
    render(<AcceptInvite apiUrl={API} token="tok-1" mode="invite" />);
    await screen.findByRole('heading', { name: 'Join Acme' });
    expect(window.location.hash).toBe('');
    expect(window.location.href).not.toContain('tok-1');
  });

  it('says the server cannot be reached on a fault, not that the link is gone', async () => {
    stubApi({ 'POST /api/invites/lookup': () => json({ error: 'boom' }, 500) });
    render(<AcceptInvite apiUrl={API} token="tok-1" mode="invite" />);
    expect(await screen.findByRole('heading', { name: "Can't reach ClauseTrace" })).toBeInTheDocument();
  });
});

describe('AcceptInvite (set password)', () => {
  it('sets the Owner’s first password from a one-time link', async () => {
    stubApi({
      'POST /api/password-links/lookup': () => json({ team: 'Acme', email: 'olive@acme.dev', name: '' }),
      'POST /api/password-links/use': () => json(session('owner', 't-3')),
    });
    render(<AcceptInvite apiUrl={API} token="r-1" mode="reset" />);
    expect(await screen.findByRole('heading', { name: 'Set your password for Acme' })).toBeInTheDocument();
    fill('Olive', 'correct-horse-battery', 'correct-horse-battery', 'Set password');
    await waitFor(() => expect(useSession.getState().role).toBe('owner'));
    expect(authToken()).toBe('t-3');
  });
});
