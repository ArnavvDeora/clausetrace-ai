import { useEffect, useState, type JSX } from 'react';
import { ArrowUpRight, Circle, FileText, Network } from 'lucide-react';
import { PLAYBOOKS } from '@clausetrace/playbooks';
import {
  fetchDocuments,
  fetchOpenItems,
  markItemDone,
  startMeeting,
  type DocumentItem,
  type MeetingListItem,
  type OpenActionItem,
} from './api.js';
import { JoinCall } from './components/JoinCall.js';
import { toneFor } from './components/TypeChip.js';
import { linkProps, navigate } from './nav.js';
import { whenLabel } from './shell/Sidebar.js';
import { initials, speakerAvatar } from './speakers.js';

const PROMISES = [
  'Takes notes in any call — every line tied to what was actually said.',
  'While you talk, brings back what your team decided before, and warns when you are about to contradict it.',
  'Answers questions about anything your team has discussed, with its sources.',
];

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** "2 decisions · 3 action items · 1 conflict": what a meeting amounted to, at a glance. */
/** The people who spoke, as overlapping faces, coloured as they are in that meeting's room. */
function Faces({ speakers }: { speakers: string[] }): JSX.Element | null {
  if (speakers.length === 0) return null;
  return (
    <span aria-label={`Spoke: ${speakers.join(', ')}`} className="flex -space-x-1.5">
      {speakers.map((name) => (
        <span
          key={name}
          title={name}
          aria-hidden="true"
          className={`flex size-7 items-center justify-center rounded-full text-[10px] font-semibold text-white ring-2 ring-ink-panel ${speakerAvatar(name, speakers)}`}
        >
          {initials(name)}
        </span>
      ))}
    </span>
  );
}

function Counts({ meeting }: { meeting: MeetingListItem }): JSX.Element | null {
  const { decisions, actionItems, conflicts } = meeting;
  if (decisions === undefined || actionItems === undefined) return null;
  return (
    <span data-testid="meeting-counts" className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-fg-faint">
      <span>
        <strong className="font-semibold text-fg">{decisions}</strong> {decisions === 1 ? 'decision' : 'decisions'}
      </span>
      <span>
        <strong className="font-semibold text-fg">{actionItems}</strong> {actionItems === 1 ? 'action item' : 'action items'}
      </span>
      {conflicts !== undefined && conflicts > 0 && (
        <span className="font-medium text-signal-bad">{plural(conflicts, 'conflict', 'conflicts')}</span>
      )}
    </span>
  );
}

function HowToStart(): JSX.Element {
  return (
    <p className="text-[13px] text-fg-mid">
      Hold your meeting where you already meet. On Zoom with the ClauseTrace app installed, just start the
      meeting. For Google Meet or Teams, paste the link below. In Discord, run{' '}
      <code className="rounded bg-ink-chip px-1.5 py-0.5 font-mono text-signal-info">/clausetrace join</code>.
    </p>
  );
}

/**
 * Home. A team sees what it has met about, what is still open and what it has written
 * down, and can send ClauseTrace into its next call. Someone without a team link
 * learns what ClauseTrace is instead — never a dead end.
 *
 * `meetings` comes from the shell, which already fetched it for the sidebar.
 */
export function Landing({
  apiUrl,
  orgId,
  meetings,
  onMeetingStarted,
}: {
  apiUrl: string;
  orgId: string | null;
  meetings: MeetingListItem[] | null;
  onMeetingStarted?: () => void;
}): JSX.Element {
  const [openItems, setOpenItems] = useState<OpenActionItem[] | null>(null);
  const [docs, setDocs] = useState<DocumentItem[] | null>(null);

  useEffect(() => {
    if (orgId === null) return;
    let cancelled = false;
    void fetchOpenItems(apiUrl, orgId)
      .then((items) => !cancelled && setOpenItems(items))
      .catch(() => !cancelled && setOpenItems([]));
    void fetchDocuments(apiUrl, orgId)
      .then((list) => !cancelled && setDocs(list))
      .catch(() => !cancelled && setDocs([]));
    return () => {
      cancelled = true;
    };
  }, [apiUrl, orgId]);

  if (orgId === null) {
    return (
      <div className="mx-auto flex max-w-3xl flex-col gap-6 px-6 py-16">
        <h1 className="text-[34px] font-semibold leading-tight text-fg-bright">
          Your team&apos;s memory, in the meeting.
        </h1>
        <ul className="flex flex-col gap-2.5">
          {PROMISES.map((p) => (
            <li key={p} className="flex gap-3 text-[16px] leading-relaxed text-fg-body">
              <span aria-hidden="true" className="text-signal-info">
                ◆
              </span>
              {p}
            </li>
          ))}
        </ul>
        <HowToStart />
        <p className="text-[13px] text-fg-faint">
          Open the dashboard link the bot gives your team (type{' '}
          <code className="font-mono">/clausetrace dashboard</code> in Discord) to see your meetings here.
        </p>
      </div>
    );
  }

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6 p-6 md:p-8">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight text-fg-bright">Team memory workspace</h1>
        <p className="mt-1 text-sm text-fg-mid">
          Live notes, retrieval without asking, and contradiction checks across your calls.
        </p>
      </header>

      <JoinCall
        start={(input) => startMeeting(apiUrl, { ...input, orgId })}
        documents={{ apiUrl, orgId }}
        onStarted={(id) => {
          onMeetingStarted?.();
          navigate({ view: 'meeting', meetingId: id });
        }}
      />
      <HowToStart />

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <section aria-label="Recent meetings" className="flex flex-col gap-3 lg:col-span-7">
          <h2 className="px-0.5 text-sm font-semibold text-fg-bright">
            Recent &amp; live meetings{meetings !== null ? ` · ${meetings.length}` : ''}
          </h2>
          {meetings === null && <p className="text-[13px] text-fg-faint">Loading…</p>}
          {meetings?.length === 0 && (
            <p className="rounded-2xl border border-dashed border-edge-strong p-6 text-center text-[13px] text-fg-faint">
              No meetings yet — the first one starts the memory.
            </p>
          )}
          {meetings?.map((m) => (
            <a
              key={m.id}
              {...linkProps({ view: 'meeting', meetingId: m.id })}
              className="group flex flex-col gap-1.5 rounded-2xl border border-edge bg-ink-panel p-4 shadow-sm transition hover:border-signal-info/50 hover:shadow"
            >
              <span className="flex items-start justify-between gap-3">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-[15px] font-semibold text-fg-bright">{m.title}</span>
                  <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${toneFor(m.type)}`}>
                    {PLAYBOOKS[m.type].label}
                  </span>
                  {m.closedAt === null && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                      <span aria-hidden="true" className="size-1.5 animate-pulse rounded-full bg-emerald-500" />
                      live now
                    </span>
                  )}
                </span>
                <ArrowUpRight className="size-4 flex-none text-fg-faint group-hover:text-signal-info" aria-hidden="true" />
              </span>
              <span className="text-xs text-fg-faint">{whenLabel(m.createdAt)}</span>
              {m.summary !== null && <span className="text-[13px] leading-relaxed text-fg-mid">{m.summary}</span>}
              {(m.speakers?.length ?? 0) > 0 || m.decisions !== undefined ? (
                <span className="mt-2 flex flex-wrap items-center justify-between gap-3">
                  <Faces speakers={m.speakers ?? []} />
                  <Counts meeting={m} />
                </span>
              ) : null}
            </a>
          ))}
        </section>

        <div className="flex flex-col gap-5 lg:col-span-5">
          <section aria-label="Open action items" className="rounded-2xl border border-edge bg-ink-panel p-4 shadow-sm">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-fg-bright">Open action items</h2>
              {openItems !== null && <span className="text-xs text-fg-faint">{openItems.length} open</span>}
            </div>
            <ul className="flex flex-col gap-2">
              {openItems?.map((item) => (
                <li key={item.id} className="flex items-start gap-2.5 rounded-xl bg-ink-chip p-2.5">
                  <button
                    type="button"
                    aria-label={`Mark done: ${item.text}`}
                    title="Mark done"
                    onClick={() =>
                      void markItemDone(apiUrl, item.id, item.meetingId)
                        .then(() => setOpenItems((list) => (list ?? []).filter((x) => x.id !== item.id)))
                        .catch(() => undefined)
                    }
                    className="mt-0.5 text-fg-faint hover:text-signal-ok"
                  >
                    <Circle className="size-4" />
                  </button>
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs font-medium leading-snug text-fg">{item.text}</span>
                    <span className="mt-1 block truncate text-[11px] text-fg-faint">
                      {[item.owner, item.meetingTitle].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
            {openItems?.length === 0 && (
              <p className="text-xs text-fg-faint">All caught up — nothing open.</p>
            )}
          </section>

          <section aria-label="Team documents" className="rounded-2xl border border-edge bg-ink-panel p-4 shadow-sm">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-fg-bright">Team documents</h2>
              <a {...linkProps({ view: 'documents' })} className="text-xs font-medium text-signal-info hover:underline">
                Manage
              </a>
            </div>
            <ul className="flex flex-col gap-2">
              {docs?.slice(0, 5).map((d) => (
                <li key={d.id} className="flex items-center gap-2.5 rounded-xl bg-ink-chip p-2.5">
                  <FileText className="size-4 flex-none text-signal-info" aria-hidden="true" />
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-medium text-fg">{d.filename}</span>
                    <span className="block text-[11px] text-fg-faint">{d.passages} passages</span>
                  </span>
                </li>
              ))}
            </ul>
            {docs?.length === 0 && (
              <p className="text-xs text-fg-faint">
                None yet. Upload a policy or runbook and meetings are held to it.
              </p>
            )}
          </section>

          <a
            {...linkProps({ view: 'graph' })}
            className="flex items-center gap-2 rounded-2xl border border-edge bg-ink-panel p-4 text-sm font-medium text-signal-info shadow-sm hover:border-signal-info/50"
          >
            <Network className="size-4" aria-hidden="true" />
            Explore your team’s memory as a graph →
          </a>
        </div>
      </div>
    </div>
  );
}
