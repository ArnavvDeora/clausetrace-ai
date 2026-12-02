import { useEffect, useState, type JSX } from 'react';
import { Copy, Link2, Trash2, UserPlus } from 'lucide-react';
import {
  cancelInvite,
  createInvite,
  fetchMe,
  createResetLink,
  listInvites,
  listMembers,
  removeMember,
  renameTeam,
  splitAliases,
  updateMember,
  type InvitableRole,
  type PendingInvite,
  type Role,
  type TeamMember,
} from '../accountsApi.js';
import { applyMe, ROLE_LABEL, useCan, useSession } from '../session.js';

const INVITABLE: InvitableRole[] = ['member', 'viewer', 'admin'];
const OWNER_LOCK = 'Only an Owner can change an Owner.';
const field =
  'rounded-xl border border-edge bg-ink-sunken px-3 py-2 text-[13px] text-fg placeholder:text-fg-faint focus:border-signal-info focus:outline-none disabled:opacity-50';
const button =
  'inline-flex items-center gap-1.5 rounded-xl border border-edge-btn bg-ink-panel px-3 py-2 text-[12px] font-medium text-fg hover:border-signal-info disabled:cursor-not-allowed disabled:opacity-40';
const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** A link that exists only now: the api keeps its hash, never the link itself. */
function CopyBox({ link, testId }: { link: string; testId: string }): JSX.Element {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const copy = (): void => {
    const done = (ok: boolean): void => {
      setCopied(ok);
      setFailed(!ok);
    };
    try {
      // Absent on an insecure origin; writeText also rejects when the browser refuses.
      const pending = navigator.clipboard?.writeText(link);
      if (pending === undefined) done(false);
      else pending.then(() => done(true)).catch(() => done(false));
    } catch {
      done(false);
    }
  };
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2 rounded-xl border border-edge bg-ink-sunken px-3 py-2">
        <code data-testid={testId} className="min-w-0 flex-1 truncate font-mono text-[12px] text-fg">
          {link}
        </code>
        <button type="button" className={button} onClick={copy}>
          <Copy className="size-3.5" aria-hidden="true" />
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      {failed && (
        <p role="status" className="text-[12px] text-signal-badText">
          Copy failed — select the link and copy it
        </p>
      )}
    </div>
  );
}

export function TeamView({ apiUrl }: { apiUrl: string }): JSX.Element {
  const canManage = useCan('admin');
  const actorRole = useSession((s) => s.role);
  const team = useSession((s) => s.team);
  const selfId = useSession((s) => s.user?.id ?? null);
  const isOwner = actorRole === 'owner';
  const [members, setMembers] = useState<TeamMember[] | null>(null);
  const [invites, setInvites] = useState<PendingInvite[]>([]);
  const [fresh, setFresh] = useState<Record<string, string>>({});
  const [resetLinks, setResetLinks] = useState<Record<string, string>>({});
  const [aliasDrafts, setAliasDrafts] = useState<Record<string, string>>({});
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<InvitableRole>('member');
  const [teamName, setTeamName] = useState(team?.name ?? '');
  const [error, setError] = useState<string | null>(null);

  const reload = (): void => {
    void listMembers(apiUrl)
      .then((list) => {
        setMembers(list);
        useSession.setState({ members: list });
      })
      .catch((err: unknown) => setError(errorText(err)));
    void listInvites(apiUrl)
      .then(setInvites)
      .catch((err: unknown) => setError(errorText(err)));
  };

  useEffect(() => {
    if (canManage.allowed) reload();
  }, [apiUrl, canManage.allowed]);

  /** Runs a change, then re-reads the team; a refusal shows the api's reason. */
  const act = (change: Promise<unknown>): void => {
    setError(null);
    void change.then(reload).catch((err: unknown) => setError(errorText(err)));
  };

  if (!canManage.allowed) return <p className="p-8 text-sm text-fg-mid">Only Owners and Admins can manage the team.</p>;

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6 p-6">
      <h1 className="text-[22px] font-semibold text-fg-bright">Team</h1>
      {error !== null && (
        <p role="alert" className="rounded-xl border border-signal-bad/40 bg-signal-bad/10 px-3 py-2 text-[13px] text-signal-badText">
          {error}
        </p>
      )}

      {isOwner && (
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            act(renameTeam(apiUrl, teamName.trim()).then((t) => useSession.setState({ team: t })));
          }}
        >
          <label className="flex flex-1 flex-col gap-1 text-[12px] font-medium text-fg-mid">
            Team name
            <input className={field} value={teamName} maxLength={100} required onChange={(e) => setTeamName(e.target.value)} />
          </label>
          <button type="submit" className={button}>
            Rename team
          </button>
        </form>
      )}

      <section aria-labelledby="invite-heading" className="flex flex-col gap-3 rounded-2xl border border-edge bg-ink-panel p-4">
        <h2 id="invite-heading" className="text-[13px] font-semibold text-fg-bright">
          Invite someone
        </h2>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            void createInvite(apiUrl, { email: email.trim(), role })
              .then((invite) => {
                setFresh((f) => ({ ...f, [invite.id]: invite.link }));
                setEmail('');
                reload();
              })
              .catch((err: unknown) => setError(errorText(err)));
          }}
        >
          <input
            aria-label="Invite email"
            type="email"
            required
            placeholder="name@company.com"
            className={`${field} min-w-[220px] flex-1`}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <select aria-label="Invite role" className={field} value={role} onChange={(e) => setRole(e.target.value as InvitableRole)}>
            {INVITABLE.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABEL[r]}
              </option>
            ))}
          </select>
          <button type="submit" className={button}>
            <UserPlus className="size-3.5" aria-hidden="true" />
            Create invite link
          </button>
        </form>
        <p className="text-[12px] text-fg-faint">
          Copy the link and send it yourself. It works once, for 7 days, and is shown only now.
        </p>
      </section>

      <section aria-labelledby="pending-heading" className="flex flex-col gap-2">
        <h2 id="pending-heading" className="text-[13px] font-semibold text-fg-bright">
          Pending invites · {invites.length}
        </h2>
        {invites.length === 0 && <p className="text-[12px] text-fg-faint">No pending invites.</p>}
        {invites.map((i) => (
          <div key={i.id} className="flex flex-col gap-2 rounded-xl bg-ink-chip p-3">
            <div className="flex items-center justify-between gap-2 text-[13px]">
              <span>
                {i.email} · {ROLE_LABEL[i.role]} · expires {new Date(i.expiresAt).toLocaleDateString()}
              </span>
              <button type="button" className={button} aria-label={`Cancel invite for ${i.email}`} onClick={() => act(cancelInvite(apiUrl, i.id))}>
                Cancel
              </button>
            </div>
            {fresh[i.id] !== undefined ? (
              <CopyBox link={fresh[i.id]!} testId="invite-link" />
            ) : (
              <span className="text-[11px] text-fg-faint">Links are shown once. Cancel and invite again for a new one.</span>
            )}
          </div>
        ))}
      </section>

      <section aria-labelledby="members-heading" className="flex flex-col gap-2">
        <h2 id="members-heading" className="text-[13px] font-semibold text-fg-bright">
          Members{members !== null ? ` · ${members.length}` : ''}
        </h2>
        {members?.map((m) => {
          const name = m.name || m.email;
          const locked = m.role === 'owner' && !isOwner;
          const options: Role[] = locked ? ['owner'] : isOwner ? ['owner', 'admin', 'member', 'viewer'] : ['admin', 'member', 'viewer'];
          const draft = aliasDrafts[m.userId] ?? m.aliases.join(', ');
          return (
            <div key={m.userId} className="flex flex-col gap-2 rounded-xl border border-edge bg-ink-panel p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium text-fg-bright">{name}</span>
                  <span className="block truncate text-[11px] text-fg-faint">{m.email}</span>
                </span>
                <select
                  aria-label={`Role for ${name}`}
                  className={field}
                  value={m.role}
                  disabled={locked}
                  title={locked ? OWNER_LOCK : undefined}
                  onChange={(e) => {
                    const next = e.target.value as Role;
                    if (next === 'owner' && !window.confirm(`Make ${name} an Owner? Owners have full control of the team.`)) {
                      e.target.value = m.role;
                      return;
                    }
                    const mine = m.userId === selfId;
                    act(
                      updateMember(apiUrl, m.userId, { role: next }).then(async () => {
                        // Own role: the sidebar and the controls read it from the session.
                        if (!mine) return;
                        const me = await fetchMe(apiUrl);
                        if (me !== null) applyMe(me);
                      }),
                    );
                  }}
                >
                  {options.map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABEL[r]}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className={button}
                  aria-label={`Reset link for ${name}`}
                  disabled={locked}
                  title={locked ? OWNER_LOCK : 'Make a one-time link (24 h) to set a new password'}
                  onClick={() => {
                    setError(null);
                    void createResetLink(apiUrl, m.userId)
                      .then((r) => setResetLinks((x) => ({ ...x, [m.userId]: r.link })))
                      .catch((err: unknown) => setError(errorText(err)));
                  }}
                >
                  <Link2 className="size-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className={button}
                  aria-label={`Remove ${name}`}
                  disabled={locked}
                  title={locked ? OWNER_LOCK : `Remove ${name} from the team`}
                  onClick={() => {
                    if (window.confirm(`Remove ${name} from the team?`)) act(removeMember(apiUrl, m.userId));
                  }}
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                </button>
              </div>
              <div className="flex gap-2">
                <input
                  aria-label={`Aliases for ${name}`}
                  className={`${field} flex-1`}
                  placeholder="Other names the transcript uses, comma-separated"
                  value={draft}
                  onChange={(e) => setAliasDrafts((d) => ({ ...d, [m.userId]: e.target.value }))}
                />
                <button
                  type="button"
                  className={button}
                  aria-label={`Save aliases for ${name}`}
                  onClick={() => act(updateMember(apiUrl, m.userId, { aliases: splitAliases(draft) }))}
                >
                  Save
                </button>
              </div>
              {resetLinks[m.userId] !== undefined && <CopyBox link={resetLinks[m.userId]!} testId="reset-link" />}
            </div>
          );
        })}
      </section>
    </div>
  );
}
