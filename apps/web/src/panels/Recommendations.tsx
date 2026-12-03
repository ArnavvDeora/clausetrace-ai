import { useState, type JSX } from 'react';
import { Check, GitPullRequest, ListPlus, Milestone, MessageSquareText, X } from 'lucide-react';
import type { IncidentState, Recommendation } from '@clausetrace/shared';
import { useMeetingStore } from '../store/meetingStore.js';

type Status = 'idle' | 'busy' | 'done' | 'failed';

const KIND: Record<Recommendation['kind'], { label: string; icon: typeof ListPlus }> = {
  advice: { label: 'Advice', icon: MessageSquareText },
  agenda: { label: 'Agenda', icon: ListPlus },
  state: { label: 'Incident state', icon: Milestone },
};

/** "Move to Mitigating", not "Move to MITIGATING": a button speaks, an enum shouts. */
const titleCase = (s: string): string => s.charAt(0) + s.slice(1).toLowerCase();

function Card({
  tag,
  icon: Icon,
  text,
  segmentIds,
  cites,
  action,
  onAct,
  onDismiss,
}: {
  tag: string;
  icon: typeof ListPlus;
  text: string;
  segmentIds?: string[];
  /** The document passage the card rests on, already labelled. */
  cites?: string;
  /** The button's label; absent for advice, which is read rather than applied. */
  action?: string;
  onAct?: () => Promise<unknown> | unknown;
  onDismiss: () => void;
}): JSX.Element {
  const [status, setStatus] = useState<Status>('idle');
  const highlight = useMeetingStore((s) => s.highlightSegments);

  return (
    <article data-testid="recommendation" className="flex animate-arrive flex-col gap-2 rounded-xl bg-ink-chip p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-label text-signal-info">
          <Icon className="size-3.5" aria-hidden="true" />
          {tag}
        </span>
        {status === 'done' ? (
          <span className="flex items-center gap-1 text-[11px] font-medium text-signal-ok">
            <Check className="size-3.5" aria-hidden="true" />
            Applied
          </span>
        ) : (
          <button
            type="button"
            aria-label={`Dismiss: ${text}`}
            title="Not now"
            onClick={onDismiss}
            className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-[11px] text-fg-faint hover:bg-ink-raised hover:text-fg-mid"
          >
            <X className="size-3" aria-hidden="true" />
            Dismiss
          </button>
        )}
      </div>
      <p className="text-[12.5px] leading-relaxed text-fg-body">{text}</p>
      {cites !== undefined && <p className="text-[11px] text-fg-faint">From {cites}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {action !== undefined && onAct !== undefined && status !== 'done' && (
          <button
            type="button"
            disabled={status === 'busy'}
            onClick={() => {
              setStatus('busy');
              void Promise.resolve()
                .then(onAct)
                .then(
                  () => setStatus('done'),
                  () => setStatus('failed'),
                );
            }}
            className="rounded-lg border border-edge-btn bg-ink-panel px-2.5 py-1 text-[11px] font-medium text-fg hover:border-signal-info disabled:opacity-50"
          >
            {status === 'busy' ? 'Working…' : status === 'failed' ? `Retry: ${action}` : action}
          </button>
        )}
        {segmentIds !== undefined && segmentIds.length > 0 && (
          <button
            type="button"
            onClick={() => highlight(segmentIds)}
            className="text-[11px] text-signal-info hover:underline"
          >
            Why this?
          </button>
        )}
      </div>
    </article>
  );
}

/**
 * What the copilot suggests doing next. Each card's button does the real thing —
 * adds the agenda item, moves the incident, files the issues — and every model-made
 * card shows the lines it rests on. Dismissing is this reader's alone.
 */
export function Recommendations({
  onAddAgenda,
  onSetState,
  onFileAll,
}: {
  onAddAgenda: (item: string) => Promise<void>;
  /** Absent outside an incident; returns false when the connection is down. */
  onSetState?: (state: IncidentState) => boolean;
  /** Absent when GitHub is not set up here. */
  onFileAll?: () => Promise<void>;
}): JSX.Element | null {
  const recommendations = useMeetingStore((s) => s.recommendations);
  const dismissed = useMeetingStore((s) => s.dismissedRecommendations);
  const dismiss = useMeetingStore((s) => s.dismissRecommendation);
  const notes = useMeetingStore((s) => s.notes);
  const tickets = useMeetingStore((s) => s.tickets);

  const visible = recommendations.filter((r) => !dismissed.includes(r.id));
  // Not the model's: a plain count of action items no issue exists for yet.
  const unfiled = (notes?.sections.action_items ?? []).filter((a) => tickets[a.text] === undefined);
  const fileKey = `file-${unfiled.length}`;
  const showFile = onFileAll !== undefined && unfiled.length > 0 && !dismissed.includes(fileKey);

  if (visible.length === 0 && !showFile) return null;

  return (
    <section aria-label="Recommendations" className="flex flex-col gap-2">
      {visible.map((r) => {
        const kind = KIND[r.kind];
        const act =
          r.kind === 'agenda' && r.agendaItem !== undefined
            ? { label: `Add "${r.agendaItem}"`, run: () => onAddAgenda(r.agendaItem!) }
            : r.kind === 'state' && r.state !== undefined && onSetState !== undefined
              ? {
                  label: `Move to ${titleCase(r.state)}`,
                  run: () => {
                    if (!onSetState(r.state!)) throw new Error('offline');
                  },
                }
              : null;
        return (
          <Card
            key={r.id}
            tag={kind.label}
            icon={kind.icon}
            text={r.text}
            segmentIds={r.segmentIds}
            {...(r.cites ? { cites: r.cites.label } : {})}
            {...(act !== null ? { action: act.label, onAct: act.run } : {})}
            onDismiss={() => dismiss(r.id)}
          />
        );
      })}
      {showFile && (
        <Card
          key={fileKey}
          tag="Tickets"
          icon={GitPullRequest}
          text={`${unfiled.length} action ${unfiled.length === 1 ? 'item is' : 'items are'} not filed yet. File ${
            unfiled.length === 1 ? 'it' : 'them'
          } in GitHub — the ticket agent checks for duplicates first.`}
          action={`File ${unfiled.length === 1 ? 'issue' : `${unfiled.length} issues`}`}
          onAct={onFileAll}
          onDismiss={() => dismiss(fileKey)}
        />
      )}
    </section>
  );
}
