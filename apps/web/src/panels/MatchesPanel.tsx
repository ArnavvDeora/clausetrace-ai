import type { JSX } from 'react';
import type { HistoricalMatch } from '@clausetrace/shared';
import { useIncidentStore } from '../store/incidentStore.js';
import { PanelShell, type PanelStatus } from '../components/PanelShell.js';
import { logStudyEvent } from '../study.js';

const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:8080';

/** How many matches get the full treatment before the rest become a list. */
const DETAILED = 3;

export type MatchBand = 'Strong' | 'Possible';

/**
 * Confidence from signal provenance, not from the score. The scores are RRF sums
 * that cluster within thousandths of each other — printing one implies a precision
 * the ranking does not have. An exact entity hit is a different *kind* of evidence
 * from a semantic neighbour, and that difference is one an engineer can act on.
 */
export function bandFor(match: HistoricalMatch): MatchBand {
  return match.signals.some((s) => s.startsWith('entity:')) ? 'Strong' : 'Possible';
}

function MatchCard({ match }: { match: HistoricalMatch }): JSX.Element {
  const band = bandFor(match);
  const ours = match.source === 'INCIDENT';

  return (
    <article
      data-testid="match-card"
      // The treatment arm's primary measure: which match the participant read, and
      // when. Outside a study session this logs nothing.
      onClick={() => logStudyEvent(API_URL, 'match_opened', match.docId)}
      className="flex flex-col gap-2.5 border-b border-edge-soft px-4 py-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span
          className={`rounded-sm px-1.5 py-1 font-mono text-[9.5px] font-semibold uppercase tracking-label ${
            band === 'Strong'
              ? 'bg-signal-ok text-ink'
              : 'border border-edge-chip bg-ink-chip text-fg-mid'
          }`}
        >
          {band}
        </span>
        <span
          data-testid="match-provenance"
          className={`rounded-sm px-1.5 py-1 font-mono text-[9.5px] font-semibold uppercase tracking-label ${
            ours
              ? 'border border-signal-info/45 text-signal-info'
              : 'border border-dashed border-edge-btn text-fg-dim'
          }`}
        >
          {ours ? 'Ours' : 'Public'}
        </span>
        <span className="text-[11px] text-fg-faint">
          {ours ? 'your own incident history' : 'mined post-mortem corpus'}
        </span>
        <span className="ml-auto font-mono text-[11px] text-fg-faint">{match.date}</span>
      </div>

      <h3 className="text-[17px] font-semibold leading-snug text-fg">{match.title}</h3>

      {/* Empty fields are dropped, not rendered as a heading over nothing: not every
          mined post-mortem states a root cause, and a blank section under a label
          reads as a system that failed rather than as a corpus that is uneven. */}
      {match.resolution.trim() !== '' && (
        // The fix is the product, and it is the only thing here with a rule beside it.
        <div className="grid grid-cols-[3px_1fr] gap-3">
          <span className="rounded-sm bg-signal-ok/85" />
          <div className="flex flex-col gap-1">
            <span className="font-mono text-[9.5px] font-semibold uppercase tracking-badge text-signal-ok">
              Resolution
            </span>
            <p className="text-[15px] leading-normal text-fg-bright">{match.resolution}</p>
          </div>
        </div>
      )}

      {/* The root cause is context for the fix, so it is subordinate to it. */}
      {match.rootCause.trim() !== '' && (
        <div className="grid grid-cols-[3px_1fr] gap-3">
          <span />
          <div className="flex flex-col gap-0.5">
            <span className="font-mono text-[9.5px] font-semibold uppercase tracking-badge text-fg-faint">
              Root cause
            </span>
            <p className="text-[13px] leading-normal text-fg-mid">{match.rootCause}</p>
          </div>
        </div>
      )}

      {/* Responders trust a match they can see the reasoning for, and dismiss one
          they cannot. The signal strings are shown as the retriever emitted them. */}
      {match.signals.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <span className="font-mono text-[9.5px] font-semibold uppercase tracking-label text-fg-ghost">
            Why
          </span>
          {match.signals.map((signal) => (
            <span
              key={signal}
              className="rounded-sm border border-edge-chip bg-ink-chip px-1.5 py-1 font-mono text-[11px] text-fg-mid"
            >
              {signal}
            </span>
          ))}
        </div>
      )}
    </article>
  );
}

function MatchRow({ match }: { match: HistoricalMatch }): JSX.Element {
  const ours = match.source === 'INCIDENT';

  return (
    <div
      data-testid="match-row"
      onClick={() => logStudyEvent(API_URL, 'match_opened', match.docId)}
      className="flex items-center gap-3 border-b border-edge-soft/60 px-4 py-2.5"
    >
      <span
        aria-hidden="true"
        className={`size-1.5 flex-none rounded-full ${ours ? 'bg-signal-info' : 'bg-fg-ghost/60'}`}
      />
      <span className="truncate text-[13px] text-fg-mid">{match.title}</span>
      <span className="ml-auto flex-none font-mono text-[10.5px] uppercase text-fg-ghost">
        {ours ? 'Ours' : 'Public'}
      </span>
      <span className="flex-none font-mono text-[10.5px] text-fg-ghost">{match.date}</span>
    </div>
  );
}

export function MatchesPanel(): JSX.Element {
  const matches = useIncidentStore((s) => s.matches);
  const connection = useIncidentStore((s) => s.connection);
  const health = useIncidentStore((s) => s.health);

  const retrievalDegraded =
    health !== null && health.stage === 'retrieval' && health.status !== 'OK';
  const status: PanelStatus =
    matches.length === 0
      ? 'empty'
      : connection === 'offline'
        ? 'stale'
        : retrievalDegraded
          ? 'degraded'
          : 'ready';

  return (
    <PanelShell
      title="Seen before"
      subtitle="retrieved from incident memory"
      prominent
      status={status}
      count={matches.length === 0 ? undefined : matches.length}
      degradedMessage="Keyword fallback"
      emptyMessage="No similar incidents yet — matches appear on their own as the call names error codes, services and symptoms."
    >
      {matches.slice(0, DETAILED).map((match) => (
        <MatchCard key={match.docId} match={match} />
      ))}

      {matches.length > DETAILED && (
        <div className="bg-ink-sunken">
          {matches.slice(DETAILED).map((match) => (
            <MatchRow key={match.docId} match={match} />
          ))}
        </div>
      )}
    </PanelShell>
  );
}
