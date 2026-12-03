import type { JSX } from 'react';
import {
  BarChart3,
  Clock,
  FileText,
  Home,
  ListTodo,
  Moon,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Sparkles,
  Sun,
  Users,
} from 'lucide-react';
import { PLAYBOOKS } from '@clausetrace/playbooks';
import type { MeetingListItem } from '../api.js';
import { linkProps, type Route } from '../nav.js';
import type { Theme } from '../theme.js';
import { initials } from '../speakers.js';
import { ROLE_LABEL, roleAtLeast, useSession } from '../session.js';

/** "Today, 08:12", "Yesterday, 14:00", or "19 Nov, 10:00". */
export function whenLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const day = (x: Date): number => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86_400_000);
  if (diff === 0) return `Today, ${time}`;
  if (diff === 1) return `Yesterday, ${time}`;
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${time}`;
}

const NAV: Array<{ route: Route; label: string; icon: typeof Home }> = [
  { route: { view: 'home' }, label: 'Home', icon: Home },
  { route: { view: 'tasks' }, label: 'Tasks', icon: ListTodo },
  { route: { view: 'graph' }, label: 'Knowledge Graph', icon: Network },
  { route: { view: 'documents' }, label: 'Team Documents', icon: FileText },
  { route: { view: 'insights' }, label: 'Team Insights', icon: BarChart3 },
];

/** Owners and Admins only: the api refuses everyone else anyway. */
const TEAM_NAV: { route: Route; label: string; icon: typeof Home } = { route: { view: 'team' }, label: 'Team', icon: Users };

export function Sidebar({
  route,
  open,
  onToggleOpen,
  meetings,
  documentCount,
  theme,
  onToggleTheme,
}: {
  route: Route;
  open: boolean;
  onToggleOpen: () => void;
  /** Null while loading, or when no team is known. */
  meetings: MeetingListItem[] | null;
  documentCount: number | null;
  theme: Theme;
  onToggleTheme: () => void;
}): JSX.Element {
  const dark = theme === 'dark';
  const status = useSession((s) => s.status);
  const user = useSession((s) => s.user);
  const team = useSession((s) => s.team);
  const role = useSession((s) => s.role);
  const nav = status === 'user' && role !== null && roleAtLeast(role, 'admin') ? [...NAV, TEAM_NAV] : NAV;

  return (
    <aside
      aria-label="Navigation"
      className={`hidden flex-none flex-col justify-between border-r border-edge bg-ink-side transition-[width] duration-200 md:flex ${
        open ? 'w-64' : 'w-16'
      }`}
    >
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto p-3">
        <div className={`flex items-center px-1 py-1 ${open ? 'justify-between' : 'justify-center'}`}>
          {open && (
            <a {...linkProps({ view: 'home' })} className="flex items-center gap-2">
              <span className="flex size-7 items-center justify-center rounded-xl bg-gradient-to-br from-[#1A73E8] via-[#6366F1] to-[#8B5CF6] text-white shadow-sm">
                <Sparkles className="size-4" aria-hidden="true" />
              </span>
              <span className="text-[15px] font-semibold tracking-tight text-fg-bright">
                ClauseTrace{' '}
                <span className="bg-gradient-to-r from-[#1A73E8] to-[#8B5CF6] bg-clip-text text-transparent">
                  AI
                </span>
              </span>
            </a>
          )}
          <button
            type="button"
            onClick={onToggleOpen}
            aria-label={open ? 'Collapse sidebar' : 'Expand sidebar'}
            title={open ? 'Collapse sidebar' : 'Expand sidebar'}
            className="rounded-lg p-1.5 text-fg-mid hover:bg-ink-chip"
          >
            {open ? <PanelLeftClose className="size-4" /> : <PanelLeftOpen className="size-4" />}
          </button>
        </div>

        <a
          {...linkProps({ view: 'home' })}
          title="Add ClauseTrace to a meeting"
          className={`flex items-center justify-center gap-2 rounded-full bg-signal-info text-sm font-medium text-ink shadow-sm hover:bg-signal-info/90 ${
            open ? 'px-4 py-2.5' : 'mx-auto p-2.5'
          }`}
        >
          <Plus className="size-4 flex-none" aria-hidden="true" />
          {open ? <span>Join Meeting</span> : <span className="sr-only">Join Meeting</span>}
        </a>

        <nav className="mt-1 flex flex-col gap-0.5">
          {nav.map(({ route: target, label, icon: Icon }) => {
            const active = route.view === target.view;
            return (
              <a
                key={label}
                {...linkProps(target)}
                title={label}
                aria-current={active ? 'page' : undefined}
                className={`flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-sm font-medium ${
                  active ? 'bg-ink-raised text-signal-info' : 'text-fg-mid hover:bg-ink-chip'
                } ${open ? '' : 'justify-center'}`}
              >
                <Icon className="size-4 flex-none" aria-hidden="true" />
                {open ? (
                  <span className="flex-1 truncate">{label}</span>
                ) : (
                  <span className="sr-only">{label}</span>
                )}
                {open && target.view === 'documents' && documentCount !== null && (
                  <span className="rounded-full bg-ink-chip px-1.5 py-0.5 text-xs text-fg-mid">
                    {documentCount}
                  </span>
                )}
              </a>
            );
          })}
        </nav>

        {open && meetings !== null && (
          <section aria-label="Meeting history" className="mt-3">
            <h2 className="mb-1.5 px-2.5 text-[11px] font-semibold uppercase tracking-label text-fg-faint">
              Meeting history
            </h2>
            {meetings.length === 0 && (
              <p className="px-2.5 text-[12px] text-fg-faint">No meetings yet.</p>
            )}
            <div className="flex flex-col gap-1">
              {meetings.map((m) => {
                const selected = route.view === 'meeting' && route.meetingId === m.id;
                const live = m.closedAt === null;
                return (
                  <a
                    key={m.id}
                    {...linkProps({ view: 'meeting', meetingId: m.id })}
                    aria-current={selected ? 'page' : undefined}
                    className={`flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-sm ${
                      selected
                        ? 'bg-ink-panel font-medium text-fg-bright shadow-sm dark:bg-ink-chip'
                        : 'text-fg-mid hover:bg-ink-chip'
                    }`}
                  >
                    {live ? (
                      <span className="relative flex size-2.5 flex-none" aria-label="Live">
                        <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                        <span className="relative inline-flex size-2.5 rounded-full bg-emerald-500" />
                      </span>
                    ) : (
                      <Clock className="size-3.5 flex-none text-fg-faint" aria-hidden="true" />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px]">{m.title}</span>
                      <span className="block truncate text-[11px] text-fg-faint">
                        {live ? 'Live now' : whenLabel(m.createdAt)} · {PLAYBOOKS[m.type].label}
                      </span>
                    </span>
                  </a>
                );
              })}
            </div>
          </section>
        )}
      </div>

      <div className="flex flex-col gap-1 border-t border-edge p-3">
        {status === 'user' && user !== null && role !== null && team !== null && (
          <a
            {...linkProps({ view: 'profile' })}
            aria-label="My profile"
            title="My profile"
            aria-current={route.view === 'profile' ? 'page' : undefined}
            className={`flex items-center gap-2.5 rounded-xl px-2.5 py-2 hover:bg-ink-chip ${open ? '' : 'justify-center'}`}
          >
            <span
              aria-hidden="true"
              className="flex size-7 flex-none items-center justify-center rounded-full bg-signal-info/20 text-[11px] font-semibold text-signal-info"
            >
              {initials(user.name || user.email)}
            </span>
            {open && (
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium text-fg-bright">{user.name || user.email}</span>
                <span className="block truncate text-[11px] text-fg-faint">
                  {ROLE_LABEL[role]} · {team.name}
                </span>
              </span>
            )}
          </a>
        )}
        <button
          type="button"
          onClick={onToggleTheme}
          title={dark ? 'Switch to light theme' : 'Switch to dark theme'}
          className={`flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-sm font-medium text-fg-mid hover:bg-ink-chip ${
            open ? '' : 'justify-center'
          }`}
        >
          {dark ? (
            <Sun className="size-4 text-amber-300" aria-hidden="true" />
          ) : (
            <Moon className="size-4 text-indigo-600" aria-hidden="true" />
          )}
          {open ? <span>{dark ? 'Light theme' : 'Dark theme'}</span> : <span className="sr-only">Toggle theme</span>}
        </button>
      </div>
    </aside>
  );
}
