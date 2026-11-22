import type { JSX } from 'react';
import type { HistoricalMatch } from '@clausetrace/shared';
import { useMeetingStore } from '../store/meetingStore.js';
import { PanelShell, type PanelStatus } from '../components/PanelShell.js';
import { logStudyEvent } from '../study.js';

const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:8080';

/** How many matches get the full treatment before the rest become a list. */
const DETAILED = 3;

export type MatchBand = 'Strong' | 'Possible';

/**
 * Confidence from signal provenance, not from the score. The scores are RRF sums
 * that cluster within thousandths of each other — printing one implies a precision
 * the ranking does not have. An exact identifier hit is a different *kind* of
 * evidence from a neighbour in meaning, and that difference is one a person can act on.
 * The signals are the retriever's arm names, as enrich.ts emits them.
 */
export function bandFor(match: HistoricalMatch): MatchBand {
  return match.signals.includes('entity') ? 'Strong' : 'Possible';
}

const WHY: Record<string, string> = {
  entity: 'same identifiers',
  lexical: 'same words',
  semantic: 'similar meaning',
};

/** A reason a person can weigh, rather than the name of the arm that found it. */
export const whyLabel = (signal: string): string => WHY[signal] ?? signal;

/** Where a match came from, said the way the room would say it. */
function provenanceOf(source: HistoricalMatch['source']): { label: string; caption: string } {
  if (source === 'MEETING') return { label: 'Ours', caption: 'from a past meeting' };
  if (source === 'DECISION') return { label: 'Decision', caption: 'decided in a past meeting' };
  if (source === 'DOCUMENT') return { label: 'Doc', caption: 'from your team’s documents' };
  return { label: 'Public', caption: 'mined post-mortem corpus' };
}

/** A decision is the precise memory of a meeting; the meeting's own card would repeat it. */
export function dedupe(matches: HistoricalMatch[]): HistoricalMatch[] {
  const decided = new Set(
    matches.filter((m) => m.source === 'DECISION' && m.meetingId).map((m) => m.meetingId),
  );
  return matches.filter(
    (m) => !(m.source === 'MEETING' && m.meetingId && decided.has(m.meetingId)),
  );
}

function MatchCard({ match }: { match: HistoricalMatch }): JSX.Element {
  const band = bandFor(match);
  const ours = match.source === 'MEETING' || match.source === 'DECISION' || match.source === 'DOCUMENT';
  const provenance = provenanceOf(match.source);

  return (
    <article
      data-testid="match-card"
      // The treatment arm's primary measure: which match the participant read, and
      // when. Outside a study session this logs nothing.
      onClick={() => logStudyEvent(API_URL, 'match_opened', match.docId)}
      className="mx-3 mt-3 flex animate-arrive flex-col gap-2 rounded-xl bg-ink-chip p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span
          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-label ${
            band === 'Strong'
              ? 'bg-signal-ok text-ink'
              : 'border border-edge-chip bg-ink-chip text-fg-mid'
          }`}
        >
          {band}
        </span>
        <span
          data-testid="match-provenance"
          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-label ${
            ours
              ? 'border border-signal-info/45 text-signal-info'
              : 'border border-dashed border-edge-btn text-fg-dim'
          }`}
        >
          {provenance.label}
        </span>
        <span className="text-[11px] text-fg-faint">{provenance.caption}</span>
        <span className="ml-auto font-mono text-[11px] text-fg-faint">{match.date}</span>
      </div>

      <h3 className="text-[13.5px] font-semibold leading-snug text-fg-bright">{match.title}</h3>

      {/* Empty fields are dropped, not rendered as a heading over nothing: not every
          mined post-mortem states a root cause, and a blank section under a label
          reads as a system that failed rather than as a corpus that is uneven. */}
      {match.resolution.trim() !== '' && (
        // The fix is the product, and it is the only thing here with a rule beside it.
        <div className="grid grid-cols-[3px_1fr] gap-3">
          <span className="rounded-sm bg-signal-ok/85" />
          <div className="flex flex-col gap-1">
            <span className="font-mono text-[9.5px] font-semibold uppercase tracking-badge text-signal-ok">
              {match.source === 'DOCUMENT' ? 'Says' : match.source === 'DECISION' ? 'Decided' : 'Resolution'}
            </span>
            <p className="text-[12.5px] leading-normal text-fg-body">{match.resolution}</p>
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
            <p className="text-[12px] leading-normal text-fg-mid">{match.rootCause}</p>
          </div>
        </div>
      )}

      {/* People trust a match they can see the reasoning for, and dismiss one they
          cannot — so the reason is said in words, not in the retriever's arm names. */}
      {match.signals.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <span className="font-mono text-[9.5px] font-semibold uppercase tracking-label text-fg-ghost">
            Why
          </span>
          {match.signals.map((signal) => (
            <span
              key={signal}
              className="rounded-full border border-edge-chip bg-ink-panel px-2 py-0.5 text-[10.5px] text-fg-mid"
            >
              {whyLabel(signal)}
            </span>
          ))}
        </div>
      )}
    </article>
  );
}

function MatchRow({ match }: { match: HistoricalMatch }): JSX.Element {
  const ours = match.source === 'MEETING' || match.source === 'DECISION' || match.source === 'DOCUMENT';

  return (
    <div
      data-testid="match-row"
      onClick={() => logStudyEvent(API_URL, 'match_opened', match.docId)}
      className="flex items-center gap-3 border-b border-edge-soft px-4 py-2.5"
    >
      <span
        aria-hidden="true"
        className={`size-1.5 flex-none rounded-full ${ours ? 'bg-signal-info' : 'bg-fg-ghost/60'}`}
      />
      <span className="truncate text-[13px] text-fg-mid">{match.title}</span>
      <span className="ml-auto flex-none font-mono text-[10.5px] uppercase text-fg-ghost">
        {provenanceOf(match.source).label}
      </span>
      <span className="flex-none font-mono text-[10.5px] text-fg-ghost">{match.date}</span>
    </div>
  );
}

export function MatchesPanel({ bare = false }: { bare?: boolean } = {}): JSX.Element {
  const matches = dedupe(useMeetingStore((s) => s.matches));
  const connection = useMeetingStore((s) => s.connection);
  const health = useMeetingStore((s) => s.health);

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
      subtitle="retrieved from team memory"
      prominent
      bare={bare}
      status={status}
      count={matches.length === 0 ? undefined : matches.length}
      degradedMessage="Keyword fallback"
      emptyMessage="Nothing from memory yet — matches appear on their own as the call names services, errors and topics."
    >
      {matches.slice(0, DETAILED).map((match) => (
        <MatchCard key={match.docId} match={match} />
      ))}

      {matches.length > DETAILED && (
        <div className="mt-3 border-t border-edge-soft">
          {matches.slice(DETAILED).map((match) => (
            <MatchRow key={match.docId} match={match} />
          ))}
        </div>
      )}
    </PanelShell>
  );
}
