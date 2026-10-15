import { useEffect, type JSX } from 'react';
import { connectIncidentSocket } from './socket/client.js';
import { IncidentHeader } from './components/IncidentHeader.js';
import { TranscriptPanel } from './panels/TranscriptPanel.js';
import { MatchesPanel } from './panels/MatchesPanel.js';
import { EntitiesPanel } from './panels/EntitiesPanel.js';

const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:8080';
const INCIDENT_ID = new URLSearchParams(window.location.search).get('incident') ?? '';

/**
 * Shown instead of the header, not instead of the app: the panels below still say
 * plainly what would fill them, which is more use than a dead end.
 */
function NoIncident(): JSX.Element {
  return (
    <header className="flex flex-none flex-wrap items-center gap-x-5 gap-y-2 border-b border-edge bg-ink-header px-5 py-3.5">
      <span className="font-mono text-[10px] font-semibold uppercase tracking-badge text-fg-faint">
        ClauseTrace
      </span>
      <span className="text-[15px] font-semibold text-fg">No incident selected</span>
      <span className="text-[13px] text-fg-mid">
        ClauseTrace opens against one live incident, and this URL names none.
      </span>
      <span className="rounded border border-edge bg-ink-sunken px-2.5 py-1.5 font-mono text-[12px] text-fg-dim">
        ?incident=<span className="text-signal-info">&lt;incident-id&gt;</span>
      </span>
    </header>
  );
}

export function App(): JSX.Element {
  useEffect(() => {
    if (INCIDENT_ID === '') return;
    return connectIncidentSocket(INCIDENT_ID, API_URL);
  }, []);

  return (
    <div className="flex h-screen flex-col bg-ink text-fg">
      {INCIDENT_ID === '' ? (
        <NoIncident />
      ) : (
        <IncidentHeader apiUrl={API_URL} incidentId={INCIDENT_ID} />
      )}

      {/*
        Hierarchy matches value (§8.1): "Seen before" takes the widest column because
        it is the product, the transcript is the context that makes it mean anything,
        and entities take the narrowest share.
      */}
      <main className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-y-auto px-5 pb-4 pt-3 xl:grid-cols-[1.45fr_1fr_18rem] xl:overflow-hidden">
        <div className="min-h-[24rem] xl:min-h-0">
          <MatchesPanel />
        </div>
        <div className="min-h-[24rem] xl:min-h-0">
          <TranscriptPanel />
        </div>
        <div className="min-h-[20rem] xl:min-h-0">
          <EntitiesPanel />
        </div>
      </main>
    </div>
  );
}
