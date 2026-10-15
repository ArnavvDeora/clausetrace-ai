import { useEffect, useState, type JSX, type ReactNode } from 'react';
import { useIncidentStore } from '../store/incidentStore.js';
import {
  closeIncident,
  elapsedLabel,
  fetchIncident,
  fetchPostmortem,
  type StoredPostmortem,
} from '../api.js';
import { StatusPill } from './StatusPill.js';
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

export function IncidentHeader({
  apiUrl,
  incidentId,
}: {
  apiUrl: string;
  incidentId: string;
}): JSX.Element {
  const incident = useIncidentStore((s) => s.incident);
  const connection = useIncidentStore((s) => s.connection);
  const health = useIncidentStore((s) => s.health);
  const pendingState = useIncidentStore((s) => s.pendingState);
  const suggestion = useIncidentStore((s) => s.suggestion);
  const postmortemId = useIncidentStore((s) => s.postmortemId);
  const setIncident = useIncidentStore((s) => s.setIncident);
  const dismissSuggestion = useIncidentStore((s) => s.dismissSuggestion);

  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [closing, setClosing] = useState(false);
  const [postmortem, setPostmortem] = useState<StoredPostmortem | null>(null);
  const [viewing, setViewing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void fetchIncident(apiUrl, incidentId)
      .then((meta) => {
        if (!cancelled) setIncident(meta);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [apiUrl, incidentId, setIncident]);

  // Re-fetched when postmortemId changes, because closure finishes minutes after the
  // page loaded and the socket is what says so — one fetch at mount would miss it.
  useEffect(() => {
    let cancelled = false;
    void fetchPostmortem(apiUrl, incidentId)
      .then((doc) => {
        if (!cancelled) setPostmortem(doc);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [apiUrl, incidentId, postmortemId]);

  // One-second tick for the clock only. Nothing else subscribes to it, so the
  // transcript's re-render budget is untouched.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  if (failed) {
    return (
      <header
        data-testid="incident-error"
        className="flex flex-none items-center gap-3 border-b border-edge bg-ink-header px-5 py-4 text-sm text-signal-badText"
      >
        Could not load this incident.
      </header>
    );
  }

  return (
    <>
      <header className="flex flex-none flex-wrap items-stretch gap-x-6 gap-y-4 border-b border-edge bg-ink-header px-5 py-3">
        <div className="flex min-w-0 flex-1 items-center gap-4">
          <span className="flex-none whitespace-nowrap rounded bg-sev px-3 py-2.5 font-mono text-[15px] font-bold tracking-wider text-sev-fg">
            {incident?.severity ?? '—'}
          </span>
          <div className="flex min-w-0 flex-col gap-1">
            <h1 className="truncate text-[19px] font-semibold leading-tight text-fg-bright">
              {incident?.title ?? 'Loading…'}
            </h1>
            <span
              title={incidentId}
              className="truncate font-mono text-[10.5px] tracking-wide text-fg-faint"
            >
              {incidentId}
            </span>
          </div>
        </div>

        <Field label="Elapsed">
          <span
            data-testid="elapsed"
            className="font-mono text-[32px] font-medium leading-none tabular-nums text-fg-bright"
          >
            {incident === null ? '00:00' : elapsedLabel(incident.createdAt, now)}
          </span>
        </Field>

        {incident !== null && (
          <Field label="Lifecycle">
            <StateStepper
              current={incident.state}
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

          <button
            type="button"
            disabled={closing || incident === null}
            onClick={() => {
              setClosing(true);
              void closeIncident(apiUrl, incidentId).finally(() => setClosing(false));
            }}
            className="rounded border border-signal-bad/45 px-3.5 py-2.5 text-xs font-semibold text-signal-badText hover:bg-signal-bad/10 disabled:opacity-50"
          >
            Close incident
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
