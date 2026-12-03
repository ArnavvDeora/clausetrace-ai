import { useEffect, useState, type JSX } from 'react';
import { UserPlus } from 'lucide-react';
import type { TeamMember } from '../accountsApi.js';
import { addAlias, loadMembers, useCan, useSession } from '../session.js';

const norm = (s: string): string => s.trim().toLowerCase();

/** The member a transcript name refers to: their name or one of their aliases. */
export function matchMember(speaker: string, members: TeamMember[]): TeamMember | null {
  const s = norm(speaker);
  return members.find((m) => norm(m.name) === s || m.aliases.some((a) => norm(a) === s)) ?? null;
}

/**
 * "Speaker 2" or a Discord nickname nobody recognises: an Owner or Admin says who it is,
 * and the name becomes that member's alias, so every later meeting knows them.
 */
export function SpeakerAlias({ speaker }: { speaker: string }): JSX.Element | null {
  const status = useSession((s) => s.status);
  const members = useSession((s) => s.members);
  const can = useCan('admin');
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const eligible = status === 'user' && can.allowed;

  useEffect(() => {
    if (eligible && members === null) void loadMembers();
  }, [eligible, members]);

  if (!eligible || members === null || matchMember(speaker, members) !== null) return null;

  return (
    <span className="relative">
      <button
        type="button"
        aria-label={`Who is ${speaker}?`}
        aria-haspopup="menu"
        aria-expanded={open}
        title="Tell ClauseTrace which team member this is"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1 rounded-full border border-edge px-1.5 py-0.5 text-[10px] text-fg-faint hover:border-signal-info hover:text-signal-info"
      >
        <UserPlus className="size-3" aria-hidden="true" />
        Who is this?
      </button>
      {open && (
        <ul
          role="menu"
          aria-label={`Who is ${speaker}?`}
          className="absolute left-0 top-6 z-20 min-w-[180px] rounded-xl border border-edge bg-ink-panel p-1 shadow-lg"
        >
          {members.length === 0 && <li className="px-2 py-1.5 text-[12px] text-fg-faint">No members yet.</li>}
          {members.map((m) => (
            <li key={m.userId} role="none">
              <button
                type="button"
                role="menuitem"
                className="w-full rounded-lg px-2 py-1.5 text-left text-[12px] text-fg hover:bg-ink-chip"
                onClick={() => {
                  setError(null);
                  void addAlias(m.userId, speaker)
                    .then(() => setOpen(false))
                    .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
                }}
              >
                This is {m.name || m.email}
              </button>
            </li>
          ))}
        </ul>
      )}
      {error !== null && (
        <span role="alert" className="ml-1 text-[10px] text-signal-badText">
          {error}
        </span>
      )}
    </span>
  );
}
