import { useState, type JSX } from 'react';
import { changePassword, splitAliases, updateProfile } from '../accountsApi.js';
import { setToken } from '../auth.js';
import { navigate } from '../nav.js';
import { applyMe, ROLE_LABEL, signOut, useSession } from '../session.js';

const field =
  'rounded-xl border border-edge bg-ink-sunken px-3 py-2 text-[13px] text-fg placeholder:text-fg-faint focus:border-signal-info focus:outline-none';
const label = 'flex flex-col gap-1 text-[12px] font-medium text-fg-mid';
const button =
  'self-start rounded-xl bg-signal-info px-4 py-2 text-[13px] font-medium text-ink hover:bg-signal-info/90 disabled:opacity-50';
const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function ProfileView({ apiUrl }: { apiUrl: string }): JSX.Element {
  const user = useSession((s) => s.user);
  const team = useSession((s) => s.team);
  const role = useSession((s) => s.role);
  const aliases = useSession((s) => s.aliases);
  const [name, setName] = useState(user?.name ?? '');
  const [aliasText, setAliasText] = useState(aliases.join(', '));
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="mx-auto flex max-w-xl flex-col gap-6 p-6">
      <div>
        <h1 className="text-[22px] font-semibold text-fg-bright">My profile</h1>
        <p className="text-[13px] text-fg-mid">
          {user?.email} · {role !== null ? ROLE_LABEL[role] : ''} · {team?.name}
        </p>
      </div>
      {message !== null && (
        <p role="status" className="rounded-xl bg-ink-chip px-3 py-2 text-[13px] text-fg">
          {message}
        </p>
      )}
      {error !== null && (
        <p role="alert" className="rounded-xl border border-signal-bad/40 bg-signal-bad/10 px-3 py-2 text-[13px] text-signal-badText">
          {error}
        </p>
      )}

      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          void updateProfile(apiUrl, { name: name.trim(), aliases: splitAliases(aliasText) })
            .then((me) => {
              applyMe(me);
              setMessage('Profile saved.');
            })
            .catch((err: unknown) => setError(errorText(err)));
        }}
      >
        <label className={label}>
          Your name
          <input className={field} value={name} maxLength={100} required onChange={(e) => setName(e.target.value)} />
        </label>
        <label className={label}>
          Aliases
          <input
            className={field}
            value={aliasText}
            placeholder="Names the transcript may use for you, comma-separated"
            onChange={(e) => setAliasText(e.target.value)}
          />
        </label>
        <button type="submit" className={button}>
          Save profile
        </button>
      </form>

      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          if (next.length < 10) {
            setError('Use at least 10 characters.');
            return;
          }
          void changePassword(apiUrl, current, next)
            .then(({ token }) => {
              // The old token died with the old password; this one replaces it.
              setToken(token);
              setCurrent('');
              setNext('');
              setMessage('Password changed.');
            })
            .catch((err: unknown) => setError(errorText(err)));
        }}
      >
        <label className={label}>
          Current password
          <input className={field} type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        </label>
        <label className={label}>
          New password
          <input className={field} type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
        </label>
        <button type="submit" className={button}>
          Change password
        </button>
      </form>

      <button
        type="button"
        className="self-start rounded-xl border border-edge-btn px-4 py-2 text-[13px] font-medium text-fg hover:border-signal-bad"
        onClick={() => {
          signOut(null);
          navigate({ view: 'signin' });
        }}
      >
        Sign out
      </button>
    </div>
  );
}
