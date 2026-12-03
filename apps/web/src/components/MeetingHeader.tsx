import { useEffect, useMemo, useState, type JSX } from 'react';
import { useMeetingStore } from '../store/meetingStore.js';
import {
  closeMeeting,
  elapsedLabel,
  fetchMeeting,
  fetchPostmortem,
  fetchSummary,
  setMeetingType,
  type StoredPostmortem,
  type StoredSummary,
} from '../api.js';
import { SummaryDialog } from './SummaryDialog.js';
import { StatusPill } from './StatusPill.js';
import { TypeChip } from './TypeChip.js';
import { SuggestionBar } from './SuggestionBar.js';
import { requestIncidentState } from '../socket/client.js';
import { PostmortemDialog } from './PostmortemDialog.js';
import { initials, speakerAvatar, speakerOrder } from '../speakers.js';
import { useCan } from '../session.js';

/**
 * One line: what the meeting is, who is in it, and what can be done to it. The
 * incident lifecycle lives with the agenda, where the room tracks progress.
 */
export function MeetingHeader({
  apiUrl,
  meetingId,
}: {
  apiUrl: string;
  meetingId: string;
}): JSX.Element {
  const can = useCan('member');
  const meeting = useMeetingStore((s) => s.meeting);
  const connection = useMeetingStore((s) => s.connection);
  const health = useMeetingStore((s) => s.health);
  const suggestion = useMeetingStore((s) => s.suggestion);
  const postmortemId = useMeetingStore((s) => s.postmortemId);
  const setMeeting = useMeetingStore((s) => s.setMeeting);
  const dismissSuggestion = useMeetingStore((s) => s.dismissSuggestion);
  const meetingType = useMeetingStore((s) => s.meetingType);
  const segments = useMeetingStore((s) => s.segments);
  const speakerFilter = useMeetingStore((s) => s.speakerFilter);
  const filterSpeaker = useMeetingStore((s) => s.filterSpeaker);
  // Severity is the incident playbook's. Until the type is known it stays, so an
  // incident never loses it while the snapshot is in flight.
  const isIncident = meetingType === null || meetingType.type === 'incident';
  const summaryReady = useMeetingStore((s) => s.summaryReady);

  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [closing, setClosing] = useState(false);
  const [closed, setClosed] = useState(false);
  const [postmortem, setPostmortem] = useState<StoredPostmortem | null>(null);
  const [viewing, setViewing] = useState(false);
  const [summary, setSummary] = useState<StoredSummary | null>(null);
  const [readingSummary, setReadingSummary] = useState(false);

  // The people in the call are the people who have spoken, in the order they first did.
  const people = useMemo(() => speakerOrder(segments), [segments]);
  const lastSpeaker = segments.at(-1)?.speaker ?? null;

  // The meeting row is the source of truth for the title and for when it ended: the api
  // sends no event for the close itself, only the summary or post-mortem that follows
  // minutes later. So the row is read on load, when a closure event lands, and every 10 s
  // while the meeting looks live. A close that arrived by
  // webhook is seen at the next poll, and a retitle (the notes name the meeting) as well.
  const socketClosedAt = useMeetingStore((s) => s.closedAt);
  const liveTitle = useMeetingStore((s) => s.liveTitle);
  const closedAt = socketClosedAt ?? meeting?.closedAt ?? null;
  useEffect(() => {
    let cancelled = false;
    const load = (): void => {
      void fetchMeeting(apiUrl, meetingId)
        .then((meta) => {
          if (cancelled) return;
          setMeeting(meta);
          // A transient failure on the first fetch is not the meeting's verdict.
          setFailed(false);
        })
        .catch(() => {
          if (!cancelled && useMeetingStore.getState().meeting === null) setFailed(true);
        });
    };
    load();
    if (closedAt !== null) return () => { cancelled = true; };
    const id = setInterval(load, 10_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [apiUrl, meetingId, setMeeting, closedAt, summaryReady, postmortemId]);

  // Re-fetched when postmortemId changes, because closure finishes minutes after the
  // page loaded and the socket is what says so — one fetch at mount would miss it.
  useEffect(() => {
    let cancelled = false;
    void fetchPostmortem(apiUrl, meetingId)
      .then((doc) => {
        if (!cancelled) setPostmortem(doc);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [apiUrl, meetingId, postmortemId]);

  // The same for every other kind of meeting, whose closure writes a summary instead.
  useEffect(() => {
    if (isIncident) return;
    let cancelled = false;
    void fetchSummary(apiUrl, meetingId)
      .then((doc) => {
        if (!cancelled) setSummary(doc);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [apiUrl, meetingId, isIncident, summaryReady]);

  // One-second tick for the clock only. Nothing else subscribes to it, so the
  // transcript's re-render budget is untouched.
  const stopped = closedAt !== null;
  useEffect(() => {
    if (stopped) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [stopped]);

  if (failed) {
    return (
      <header
        data-testid="meeting-error"
        className="flex flex-none items-center gap-3 border-b border-edge bg-ink-header px-5 py-4 text-sm text-signal-badText"
      >
        Could not load this meeting.
      </header>
    );
  }

  const ended = closed || closedAt !== null || postmortem !== null || summary !== null;

  return (
    <>
      <header className="flex flex-none flex-wrap items-center justify-between gap-3 border-b border-edge bg-ink-header px-4 py-2.5 md:px-5">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          {isIncident && (
            <span className="flex-none rounded-full bg-sev px-2.5 py-1 font-mono text-[11px] font-bold tracking-wider text-sev-fg">
              {meeting?.severity ?? '—'}
            </span>
          )}
          <div className="flex min-w-0 flex-col">
            {/* The id stays one hover away for whoever needs it; a room reads the time. */}
            <h1 title={meetingId} className="truncate text-[15px] font-semibold text-fg-bright md:text-base">
              {liveTitle ?? meeting?.title ?? 'Loading…'}
            </h1>
            {meeting !== null && (
              <span className="flex gap-1.5 truncate text-[11px] text-fg-faint">
                <span>
                  Started{' '}
                  {new Date(meeting.createdAt).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
                <span aria-hidden="true">·</span>
                <span data-testid="elapsed" title={closedAt !== null ? 'Meeting length' : 'Elapsed'} className="font-mono tabular-nums">
                  {elapsedLabel(meeting.createdAt, closedAt !== null ? Date.parse(closedAt) : now)}
                </span>
              </span>
            )}
          </div>

          {meetingType !== null && (
            <TypeChip
              value={meetingType}
              onChange={(t) => void setMeetingType(apiUrl, meetingId, t).catch(() => undefined)}
            />
          )}
          <StatusPill connection={connection} health={health} ended={ended} />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {people.length > 0 && (
            <div aria-label="Speakers — choose one to show only their lines" className="hidden items-center gap-1 lg:flex">
              {people.map((name) => {
                const filtered = speakerFilter === name;
                const speaking = name === lastSpeaker && connection === 'live' && !ended;
                return (
                  <button
                    key={name}
                    type="button"
                    aria-pressed={filtered}
                    onClick={() => filterSpeaker(name)}
                    title={filtered ? 'Show everyone' : `Show only ${name}'s lines`}
                    className={`inline-flex items-center gap-1.5 rounded-full border py-0.5 pl-0.5 pr-2.5 text-xs ${
                      filtered
                        ? 'border-signal-info bg-ink-raised text-signal-info'
                        : 'border-edge bg-ink-sunken text-fg hover:border-signal-info/50'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`flex size-5 items-center justify-center rounded-full text-[9px] font-semibold text-white ${speakerAvatar(name, people)} ${
                        speaking ? 'ring-2 ring-emerald-400' : ''
                      }`}
                    >
                      {initials(name)}
                    </span>
                    {name}
                  </button>
                );
              })}
            </div>
          )}

          {postmortem !== null && (
            <button
              type="button"
              onClick={() => setViewing(true)}
              className="rounded-full bg-signal-info px-3 py-1.5 text-xs font-medium text-ink hover:bg-signal-info/90"
            >
              Open post-mortem
            </button>
          )}
          {summary === null && !ended && !isIncident && (
            <span className="text-[11px] text-fg-faint" data-testid="summary-hint">
              Summary will be ready when the meeting ends
            </span>
          )}
          {viewing && postmortem !== null && (
            <PostmortemDialog postmortem={postmortem} onClose={() => setViewing(false)} />
          )}

          {summary !== null && (
            <button
              type="button"
              onClick={() => setReadingSummary(true)}
              className="rounded-full bg-signal-info px-3 py-1.5 text-xs font-medium text-ink hover:bg-signal-info/90"
            >
              Open summary
            </button>
          )}
          {readingSummary && summary !== null && (
            <SummaryDialog summary={summary} onClose={() => setReadingSummary(false)} />
          )}

          {!ended ? (
            <button
              type="button"
              disabled={closing || meeting === null || !can.allowed}
              title={can.allowed ? undefined : can.reason}
              onClick={() => {
                setClosing(true);
                void closeMeeting(apiUrl, meetingId)
                  .then(() => {
                    setClosed(true);
                    // The row now carries closed_at, which freezes the clock at the real end.
                    // Ignored if the room has moved to another meeting meanwhile.
                    void fetchMeeting(apiUrl, meetingId)
                      .then((m) => {
                        if (useMeetingStore.getState().meeting?.id === m.id) setMeeting(m);
                      })
                      .catch(() => undefined);
                  })
                  .catch(() => undefined)
                  .finally(() => setClosing(false));
              }}
              className="rounded-full bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-700 disabled:opacity-50"
            >
              {closing ? 'Ending…' : 'End meeting'}
            </button>
          ) : (
            postmortem === null &&
            summary === null && (
              <span className="text-[11px] text-fg-faint">Ended — writing it up…</span>
            )
          )}
        </div>
      </header>

      <SuggestionBar
        suggestion={suggestion}
        onAccept={(state) => requestIncidentState(state)}
        onDismiss={dismissSuggestion}
      />
    </>
  );
}
