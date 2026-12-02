import { useState, type FormEvent, type JSX } from 'react';
import { signIn } from '../accountsApi.js';
import { navigate } from '../nav.js';
import { applySignIn, initSession, useSession } from '../session.js';
import { AuthCard, authButton, authError, authField, authLabel } from './AuthCard.js';

export function SignIn({ apiUrl }: { apiUrl: string }): JSX.Element {
  const notice = useSession((s) => s.notice);
  const canRetry = useSession((s) => s.canRetry);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = (e: FormEvent): void => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    void signIn(apiUrl, email.trim(), password)
      .then((result) => {
        applySignIn(result);
        navigate({ view: 'home' }, { replace: true });
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setBusy(false));
  };

  return (
    <AuthCard title="Sign in to ClauseTrace">
      {notice !== null && (
        <p role="status" className="mb-3 rounded-xl bg-ink-chip px-3 py-2 text-[13px] text-fg">
          {notice}
          {canRetry && (
            <button type="button" onClick={() => void initSession(apiUrl)} className="ml-2 font-medium text-signal-info underline">
              Try again
            </button>
          )}
        </p>
      )}
      <form onSubmit={submit} className="flex flex-col gap-3">
        <label className={authLabel}>
          Email
          <input className={authField} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className={authLabel}>
          Password
          <input
            className={authField}
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {error !== null && (
          <p role="alert" className={authError}>
            {error}
          </p>
        )}
        <button type="submit" disabled={busy} className={authButton}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
      <p className="mt-4 text-[12px] text-fg-faint">No account yet? Ask your team&apos;s admin for an invite link.</p>
    </AuthCard>
  );
}
