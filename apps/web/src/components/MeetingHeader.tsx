import { useEffect, useState, type JSX, type ReactNode } from 'react';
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
import { StateStepper } from './StateStepper.js';
import { SuggestionBar } from './SuggestionBar.js';
import { requestIncidentState } from '../socket/client.js';
import { PostmortemDialog } from './PostmortemDialog.js';

/** A labelled block in the header rail, so each number says what it is. */
function Field({ label, children }: { label: string; children: ReactNode }): JSX.Element {
  return (
    <div className="flex flex-col gap-1.5 border-l border-edge pl-5">
      <span className="font-mono text-[9px] font-semibold uppercase tracking-badge text-fg-faint">
        {label}
      </span>
      {children}
    </div>
  );
}

export function MeetingHeader({
  apiUrl,
  meetingId,
}: {
  apiUrl: string;
  meetingId: string;
}): JSX.Element {
  const meeting = useMeetingStore((s) => s.meeting);
  const connection = useMeetingStore((s) => s.connection);
  const health = useMeetingStore((s) => s.health);
  const pendingState = useMeetingStore((s) => s.pendingState);
  const suggestion = useMeetingStore((s) => s.suggestion);
  const postmortemId = useMeetingStore((s) => s.postmortemId);
  const setMeeting = useMeetingStore((s) => s.setMeeting);
  const dismissSuggestion = useMeetingStore((s) => s.dismissSuggestion);
  const meetingType = useMeetingStore((s) => s.meetingType);
  // Severity and the lifecycle stepper are the incident playbook's. Until the type is
  // known they stay, so an incident never loses them while the snapshot is in flight.
  const isIncident = meetingType === null || meetingType.type === 'incident';
  const summaryReady = useMeetingStore((s) => s.summaryReady);

  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [closing, setClosing] = useState(false);
  const [postmortem, setPostmortem] = useState<StoredPostmortem | null>(null);
  const [viewing, setViewing] = useState(false);
  const [summary, setSummary] = useState<StoredSummary | null>(null);
  const [readingSummary, setReadingSummary] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void fetchMeeting(apiUrl, meetingId)
      .then((meta) => {
        if (!cancelled) setMeeting(meta);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [apiUrl, meetingId, setMeeting]);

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
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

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

  return (
    <>
      <header className="flex flex-none flex-wrap items-stretch gap-x-6 gap-y-4 border-b border-edge bg-ink-header px-5 py-3">
        <div className="flex min-w-0 flex-1 items-center gap-4">
          {isIncident && (
            <span className="flex-none whitespace-nowrap rounded bg-sev px-3 py-2.5 font-mono text-[15px] font-bold tracking-wider text-sev-fg">
              {meeting?.severity ?? '—'}
            </span>
          )}
          <div className="flex min-w-0 flex-col gap-1">
            {/* The id stays one hover away for whoever needs it; a room reads the time. */}
            <h1
              title={meetingId}
              className="truncate text-[19px] font-semibold leading-tight text-fg-bright"
            >
              {meeting?.title ?? 'Loading…'}
            </h1>
            {meeting !== null && (
              <span className="truncate text-[12px] text-fg-faint">
                Started{' '}
                {new Date(meeting.createdAt).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
            )}
          </div>
        </div>

        <Field label="Elapsed">
          <span
            data-testid="elapsed"
            className="font-mono text-[32px] font-medium leading-none tabular-nums text-fg-bright"
          >
            {meeting === null ? '00:00' : elapsedLabel(meeting.createdAt, now)}
          </span>
        </Field>

        {meetingType !== null && (
          <Field label="Type">
            <TypeChip
              value={meetingType}
              onChange={(t) => void setMeetingType(apiUrl, meetingId, t).catch(() => undefined)}
            />
          </Field>
        )}

        {meeting !== null && isIncident && (
          <Field label="Lifecycle">
            <StateStepper
              current={meeting.state}
              pending={pendingState}
              onSelect={(state) => requestIncidentState(state)}
            />
          </Field>
        )}

        <div className="ml-auto flex items-center gap-3">
          <StatusPill connection={connection} health={health} />

          {postmortem !== null && (
            <button
              type="button"
              onClick={() => setViewing(true)}
              className="rounded bg-signal-ok px-3.5 py-2.5 text-xs font-semibold text-ink hover:bg-signal-ok/85"
            >
              Open post-mortem
            </button>
          )}
          {viewing && postmortem !== null && (
            <PostmortemDialog postmortem={postmortem} onClose={() => setViewing(false)} />
          )}

          {summary !== null && (
            <button
              type="button"
              onClick={() => setReadingSummary(true)}
              className="rounded bg-signal-ok px-3.5 py-2.5 text-xs font-semibold text-ink hover:bg-signal-ok/85"
            >
              Open summary
            </button>
          )}
          {readingSummary && summary !== null && (
            <SummaryDialog summary={summary} onClose={() => setReadingSummary(false)} />
          )}

          <button
            type="button"
            disabled={closing || meeting === null}
            onClick={() => {
              setClosing(true);
              void closeMeeting(apiUrl, meetingId).finally(() => setClosing(false));
            }}
            className="rounded border border-signal-bad/45 px-3.5 py-2.5 text-xs font-semibold text-signal-badText hover:bg-signal-bad/10 disabled:opacity-50"
          >
            Close meeting
          </button>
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
