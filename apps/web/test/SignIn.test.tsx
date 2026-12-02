import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { SignIn } from '../src/views/SignIn.js';
import { useSession } from '../src/session.js';
import { authToken, setToken } from '../src/auth.js';
import { json, stubApi } from './stubApi.js';

const API = 'http://api';

beforeEach(() => {
  setToken(null);
  useSession.setState({ status: 'signedOut', apiUrl: API, notice: null });
  window.history.pushState({}, '', '/?view=signin');
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function submit(email: string, password: string): void {
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: email } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
}

describe('SignIn', () => {
  it('says why the person was signed out', () => {
    useSession.setState({ notice: 'Your session has ended. Sign in again.' });
    render(<SignIn apiUrl={API} />);
    expect(screen.getByRole('heading', { name: 'Sign in to ClauseTrace' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Your session has ended. Sign in again.');
  });

  it('shows the api’s one generic message when sign-in fails', async () => {
    stubApi({
      'POST /api/auth/login': () =>
        json({ error: 'invalid_credentials', message: 'That email and password do not match an account.' }, 401),
    });
    render(<SignIn apiUrl={API} />);
    submit('priya@acme.dev', 'wrong-password');
    expect(await screen.findByRole('alert')).toHaveTextContent('That email and password do not match an account.');
    expect(useSession.getState().status).toBe('signedOut');
  });

  it('offers Try again when the api was only unavailable', () => {
    useSession.setState({ notice: "ClauseTrace can't be reached right now. Try again in a moment.", canRetry: true });
    stubApi({ 'GET /api/auth/status': () => json({ accounts: true }) });
    render(<SignIn apiUrl={API} />);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(useSession.getState().status).toBe('loading');
  });

  it('shows the throttle message on 429', async () => {
    stubApi({
      'POST /api/auth/login': () =>
        json({ error: 'too_many_attempts', message: 'Too many attempts. Wait a minute and try again.' }, 429),
    });
    render(<SignIn apiUrl={API} />);
    submit('priya@acme.dev', 'wrong-password');
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many attempts. Wait a minute and try again.');
  });

  it('signs in, keeps the token and goes home', async () => {
    const spy = stubApi({
      'POST /api/auth/login': () =>
        json({ token: 't-9', user: { id: 'u1', email: 'priya@acme.dev', name: 'Priya' }, team: { id: 'o1', name: 'Acme' }, role: 'member', aliases: [] }),
    });
    render(<SignIn apiUrl={API} />);
    submit('priya@acme.dev', 'correct-horse-battery');
    await waitFor(() => expect(useSession.getState().status).toBe('user'));
    expect(authToken()).toBe('t-9');
    expect(window.location.search).toBe('');
    const body = JSON.parse((spy.mock.calls[0]![1] as RequestInit).body as string) as unknown;
    expect(body).toEqual({ email: 'priya@acme.dev', password: 'correct-horse-battery' });
  });
});
