import { useEffect, useState, type JSX } from 'react';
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
import { requestIncidentState } from '../socket/client.js';
import { PostmortemDialog } from './PostmortemDialog.js';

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
        className="flex items-center gap-3 border-b border-slate-800 px-4 py-2 text-sm text-rose-300"
      >
        Could not load this incident.
      </header>
    );
  }

  return (
    <header className="flex flex-wrap items-center gap-3 border-b border-slate-800 px-4 py-2 text-sm">
      <span className="rounded bg-rose-900 px-2 py-0.5 text-xs font-bold text-rose-100">
        {incident?.severity ?? '—'}
      </span>
      <span className="font-semibold text-slate-100">{incident?.title ?? 'Loading…'}</span>
      <span data-testid="elapsed" className="font-mono text-xs text-slate-400">
        {incident === null ? '00:00' : elapsedLabel(incident.createdAt, now)}
      </span>

      {incident !== null && (
        <StateStepper
          current={incident.state}
          pending={pendingState}
          suggestion={suggestion}
          onSelect={(state) => requestIncidentState(state)}
        />
      )}

      <span className="ml-auto flex items-center gap-3">
        {postmortem !== null && (
          <button
            type="button"
            onClick={() => setViewing(true)}
            className="rounded border border-emerald-800 bg-emerald-950 px-2 py-0.5 text-xs text-emerald-300 hover:bg-emerald-900"
          >
            Post-mortem ready
          </button>
        )}
        {viewing && postmortem !== null && (
          <PostmortemDialog postmortem={postmortem} onClose={() => setViewing(false)} />
        )}
        <StatusPill connection={connection} health={health} />
        <button
          type="button"
          disabled={closing || incident === null}
          onClick={() => {
            setClosing(true);
            void closeIncident(apiUrl, incidentId).finally(() => setClosing(false));
          }}
          className="rounded border border-slate-700 px-2 py-0.5 text-xs text-slate-300 hover:bg-slate-800 disabled:opacity-50"
        >
          Close incident
        </button>
      </span>
    </header>
  );
}
