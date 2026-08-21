import { useEffect, type JSX } from 'react';
import { connectIncidentSocket } from './socket/client.js';
import { IncidentHeader } from './components/IncidentHeader.js';
import { TranscriptPanel } from './panels/TranscriptPanel.js';
import { MatchesPanel } from './panels/MatchesPanel.js';
import { EntitiesPanel } from './panels/EntitiesPanel.js';

const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:8080';
const INCIDENT_ID = new URLSearchParams(window.location.search).get('incident') ?? '';

export function App(): JSX.Element {
  useEffect(() => {
    if (INCIDENT_ID === '') return;
    return connectIncidentSocket(INCIDENT_ID, API_URL);
  }, []);

  return (
    <div className="flex h-screen flex-col bg-slate-950 text-slate-200">
      {INCIDENT_ID === '' ? (
        <header className="border-b border-slate-800 px-4 py-2 text-sm text-slate-500">
          ClauseTrace — no incident selected
        </header>
      ) : (
        <IncidentHeader apiUrl={API_URL} incidentId={INCIDENT_ID} />
      )}

      {/*
        Hierarchy matches value (§8.1): "Seen before" is the largest element in the
        rail because it is the product, and entities take the smaller share.
      */}
      <main className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[1.55fr_1fr]">
        <div className="min-h-0 border-r border-slate-800">
          <TranscriptPanel />
        </div>
        <div className="grid min-h-0 grid-rows-[1.6fr_1fr]">
          <div className="min-h-0 border-b border-slate-800">
            <MatchesPanel />
          </div>
          <div className="min-h-0">
            <EntitiesPanel />
          </div>
        </div>
      </main>
    </div>
  );
}
