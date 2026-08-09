import { useEffect } from 'react';
import { connectIncidentSocket } from './socket/client.js';
import { useIncidentStore } from './store/incidentStore.js';
import { TranscriptPanel } from './panels/TranscriptPanel.js';

const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:8080';
const INCIDENT_ID = new URLSearchParams(window.location.search).get('incident') ?? '';

export function App(): JSX.Element {
  const connection = useIncidentStore((s) => s.connection);

  useEffect(() => {
    if (INCIDENT_ID === '') return;
    return connectIncidentSocket(INCIDENT_ID, API_URL);
  }, []);

  return (
    <div className="flex h-screen flex-col bg-slate-950 text-slate-200">
      <header className="flex items-center gap-3 border-b border-slate-800 px-4 py-2 text-sm">
        <span className="font-semibold">ClauseTrace</span>
        <span className="text-slate-500">{INCIDENT_ID || 'no incident selected'}</span>
        <span className="ml-auto" data-testid="connection-status">
          {connection}
        </span>
      </header>
      <main className="min-h-0 flex-1">
        <TranscriptPanel />
      </main>
    </div>
  );
}
