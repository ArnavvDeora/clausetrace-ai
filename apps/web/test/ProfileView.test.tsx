import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ProfileView } from '../src/views/ProfileView.js';
import { useSession } from '../src/session.js';
import { authToken, setToken } from '../src/auth.js';
import { json, stubApi } from './stubApi.js';

const API = 'http://api';
const USER = { id: 'u1', email: 'priya@acme.dev', name: 'Priya' };
const TEAM = { id: 'o1', name: 'Acme' };

beforeEach(() => {
  setToken('t-old');
  useSession.setState({ status: 'user', apiUrl: API, user: USER, team: TEAM, role: 'member', aliases: [], notice: null });
});
afterEach(() => {
  vi.unstubAllGlobals();
  useSession.setState({ status: 'open', user: null, team: null, role: null, aliases: [] });
});

describe('ProfileView', () => {
  it('saves name and aliases', async () => {
    const spy = stubApi({
      'PATCH /api/me': () => json({ user: { ...USER, name: 'Priya S' }, team: TEAM, role: 'member', aliases: ['Speaker 1'] }),
    });
    render(<ProfileView apiUrl={API} />);
    fireEvent.change(screen.getByLabelText('Your name'), { target: { value: 'Priya S' } });
    fireEvent.change(screen.getByLabelText('Aliases'), { target: { value: 'Speaker 1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(useSession.getState().user?.name).toBe('Priya S'));
    expect(useSession.getState().aliases).toEqual(['Speaker 1']);
    expect(JSON.parse(spy.mock.calls[0]![1]!.body as string)).toEqual({ name: 'Priya S', aliases: ['Speaker 1'] });
  });

  it('changes the password and stays signed in with the new token', async () => {
    stubApi({ 'POST /api/me/password': () => json({ token: 't-new' }) });
    render(<ProfileView apiUrl={API} />);
    fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'correct-horse-battery' } });
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'a-brand-new-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findByText('Password changed.')).toBeInTheDocument();
    expect(authToken()).toBe('t-new');
    expect(useSession.getState().status).toBe('user');
  });

  it('a wrong current password shows the reason and keeps the session and token', async () => {
    stubApi({ 'POST /api/me/password': () => json({ error: 'forbidden', reason: 'Current password is wrong.' }, 403) });
    render(<ProfileView apiUrl={API} />);
    fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'not-the-password' } });
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'a-brand-new-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Current password is wrong.');
    expect(authToken()).toBe('t-old');
    expect(useSession.getState().status).toBe('user');
  });

  it('signs out', () => {
    render(<ProfileView apiUrl={API} />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(useSession.getState().status).toBe('signedOut');
    expect(authToken()).toBeNull();
  });
});
