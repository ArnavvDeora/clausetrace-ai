import { useEffect, useState, type JSX } from 'react';
import { PLAYBOOKS } from '@clausetrace/playbooks';
import { fetchMeetings, startMeeting, type MeetingListItem } from './api.js';
import { JoinCall } from './components/JoinCall.js';
import { DocumentsPanel } from './components/DocumentsPanel.js';

const PROMISES = [
  'Takes notes in any call — every line tied to what was actually said.',
  'While you talk, brings back what your team decided before, and warns when you are about to contradict it.',
  'Answers questions about anything your team has discussed, with its sources.',
];

/**
 * The front door. Someone opening ClauseTrace without a meeting link learns what it
 * is in one screen, and a team sees what it has met about — never a dead end.
 */
export function Landing({ apiUrl, orgId }: { apiUrl: string; orgId: string | null }): JSX.Element {
  const [meetings, setMeetings] = useState<MeetingListItem[] | null>(null);

  useEffect(() => {
    if (orgId === null) return;
    let cancelled = false;
    void fetchMeetings(apiUrl, orgId)
      .then((list) => {
        if (!cancelled) setMeetings(list);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [apiUrl, orgId]);

  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col gap-10 bg-ink px-6 py-16 text-fg">
      <header className="flex flex-col gap-5">
        <span className="font-mono text-[11px] font-semibold uppercase tracking-badge text-fg-faint">
          ClauseTrace
        </span>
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
        <p className="text-[14px] text-fg-mid">
          Hold your meeting where you already meet. On Zoom with the ClauseTrace app installed,
          just start the meeting. For Google Meet or Teams, paste the link below. In Discord, run{' '}
          <code className="rounded bg-ink-sunken px-1.5 py-0.5 text-signal-info">/clausetrace join</code>.
        </p>
      </header>

      {orgId !== null && (
        <>
          <JoinCall
            start={(input) => startMeeting(apiUrl, { ...input, orgId })}
            onStarted={(id) => window.location.assign(`/?meeting=${id}`)}
          />
          <DocumentsPanel apiUrl={apiUrl} orgId={orgId} />
          <a href="/?graph=1" className="text-[14px] text-signal-info hover:underline">
            Explore your team’s memory as a graph →
          </a>
        </>
      )}

      {meetings !== null && (
        <section aria-label="Recent meetings" className="flex flex-col gap-3">
          <h2 className="font-mono text-[11px] font-semibold uppercase tracking-badge text-fg-faint">
            Recent meetings · {meetings.length}
          </h2>
          {meetings.length === 0 && (
            <p className="text-[14px] text-fg-faint">No meetings yet — the first one starts the memory.</p>
          )}
          {meetings.map((m) => (
            <a
              key={m.id}
              href={`/?meeting=${m.id}`}
              className="flex flex-col gap-1 rounded border border-edge bg-ink-panel px-4 py-3 hover:border-edge-strong"
            >
              <span className="flex flex-wrap items-center gap-2">
                <span className="text-[16px] font-semibold text-fg-bright">{m.title}</span>
                <span className="rounded-sm border border-edge-chip px-1.5 py-0.5 font-mono text-[10px] uppercase text-fg-mid">
                  {PLAYBOOKS[m.type].label}
                </span>
                {m.closedAt === null && (
                  <span className="font-mono text-[10px] uppercase text-signal-ok">● live now</span>
                )}
                <span className="ml-auto font-mono text-[11px] text-fg-faint">
                  {new Date(m.createdAt).toLocaleDateString()}
                </span>
              </span>
              {m.summary !== null && (
                <span className="text-[14px] text-fg-mid">{m.summary}</span>
              )}
            </a>
          ))}
        </section>
      )}
    </main>
  );
}
