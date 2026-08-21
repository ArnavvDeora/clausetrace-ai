import type { JSX } from 'react';
import type { HistoricalMatch } from '@clausetrace/shared';
import { useIncidentStore } from '../store/incidentStore.js';
import { PanelShell, type PanelStatus } from '../components/PanelShell.js';
import { logStudyEvent } from '../study.js';

const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:8080';

function MatchCard({ match }: { match: HistoricalMatch }): JSX.Element {
  return (
    <article
      data-testid="match-card"
      // The treatment arm's primary measure: which match the participant read, and
      // when. Outside a study session this logs nothing.
      onClick={() => logStudyEvent(API_URL, 'match_opened', match.docId)}
      className="border-b border-slate-800 p-3"
    >
      <div className="flex items-baseline gap-2">
        <h3 className="text-sm font-semibold text-slate-100">{match.title}</h3>
        <span
          data-testid="match-provenance"
          className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase text-slate-400"
        >
          {match.source === 'INCIDENT' ? 'Ours' : 'Public'}
        </span>
      </div>

      {/* The fix is the product; the root cause is context for it. */}
      <p className="mt-1 text-sm text-slate-200">{match.resolution}</p>
      <p className="mt-1 text-xs text-slate-500">{match.rootCause}</p>

      <ul className="mt-2 flex flex-wrap gap-1">
        {match.signals.map((signal) => (
          <li key={signal} className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
            {signal}
          </li>
        ))}
      </ul>
    </article>
  );
}

export function MatchesPanel(): JSX.Element {
  const matches = useIncidentStore((s) => s.matches);
  const connection = useIncidentStore((s) => s.connection);

  const status: PanelStatus =
    matches.length === 0 ? 'empty' : connection === 'offline' ? 'stale' : 'ready';

  return (
    <PanelShell
      title="Seen before"
      status={status}
      count={matches.length === 0 ? undefined : matches.length}
      emptyMessage="No similar incidents yet — matches appear as the call names symptoms."
    >
      {matches.map((match) => (
        <MatchCard key={match.docId} match={match} />
      ))}
    </PanelShell>
  );
}
