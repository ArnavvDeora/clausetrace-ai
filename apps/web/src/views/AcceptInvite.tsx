import { useEffect, useState, type FormEvent, type JSX } from 'react';
import {
  acceptInvite,
  fetchInvite,
  fetchPasswordLink,
  setPasswordFromLink,
  type InviteInfo,
  type PasswordLinkInfo,
  ApiError,
} from '../accountsApi.js';
import { navigate } from '../nav.js';
import { applySignIn, ROLE_LABEL } from '../session.js';
import { AuthCard, authButton, authError, authField, authLabel } from './AuthCard.js';

const MIN_PASSWORD = 10;

/** One page for both one-time links: joining a team, and setting a password (first or reset). */
export function AcceptInvite({ apiUrl, token, mode }: { apiUrl: string; token: string; mode: 'invite' | 'reset' }): JSX.Element {
  const [invite, setInvite] = useState<InviteInfo | null>(null);
  const [link, setLink] = useState<PasswordLinkInfo | null>(null);
  const [gone, setGone] = useState(false);
  const [unreachable, setUnreachable] = useState(false);
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // The token now lives in this component: take it out of the address bar and history.
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const load =
      mode === 'invite'
        ? fetchInvite(apiUrl, token).then((i) => {
            if (!cancelled) setInvite(i);
          })
        : fetchPasswordLink(apiUrl, token).then((l) => {
            if (cancelled) return;
            setLink(l);
            setName(l.name);
          });
    load.catch((err: unknown) => {
      if (cancelled) return;
      if (err instanceof ApiError && err.status === 410) setGone(true);
      else setUnreachable(true);
    });
    return () => {
      cancelled = true;
    };
  }, [apiUrl, token, mode]);

  if (gone) {
    return (
      <AuthCard title="This link no longer works">
        <p className="text-[14px] text-fg-mid">It has expired or was already used. Ask your admin for a new link.</p>
      </AuthCard>
    );
  }
  if (unreachable) {
    return (
      <AuthCard title="Can't reach ClauseTrace">
        <p className="text-[14px] text-fg-mid">The server can't be reached right now. Reload this page in a moment to try again.</p>
      </AuthCard>
    );
  }
  const team = invite?.team ?? link?.team;
  if (team === undefined) {
    return (
      <AuthCard title="Opening your link…">
        <p className="text-[14px] text-fg-mid">One moment.</p>
      </AuthCard>
    );
  }

  const submit = (e: FormEvent): void => {
    e.preventDefault();
    if (password.length < MIN_PASSWORD) {
      setError(`Use at least ${MIN_PASSWORD} characters.`);
      return;
    }
    if (password !== confirm) {
      setError("The passwords don't match.");
      return;
    }
    setError(null);
    setBusy(true);
    const trimmed = name.trim();
    const done =
      mode === 'invite'
        ? acceptInvite(apiUrl, token, { name: trimmed, password })
        : setPasswordFromLink(apiUrl, token, { password, ...(trimmed !== '' ? { name: trimmed } : {}) });
    void done
      .then((result) => {
        applySignIn(result);
        navigate({ view: 'home' }, { replace: true });
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setBusy(false));
  };

  return (
    <AuthCard title={mode === 'invite' ? `Join ${team}` : `Set your password for ${team}`}>
      <p className="mb-4 text-[14px] text-fg-mid">
        {invite !== null ? `You're invited as ${ROLE_LABEL[invite.role]} (${invite.email}).` : `For ${link?.email ?? ''}.`}
      </p>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <label className={authLabel}>
          Your name
          <input
            className={authField}
            autoComplete="name"
            maxLength={100}
            required={mode === 'invite'}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className={authLabel}>
          Password
          <input className={authField} type="password" autoComplete="new-password" required minLength={MIN_PASSWORD} value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        <label className={authLabel}>
          Confirm password
          <input className={authField} type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </label>
        {error !== null && (
          <p role="alert" className={authError}>
            {error}
          </p>
        )}
        <button type="submit" disabled={busy} className={authButton}>
          {busy ? 'One moment…' : mode === 'invite' ? 'Join team' : 'Set password'}
        </button>
      </form>
    </AuthCard>
  );
}
