import type { JSX } from 'react';
import type { WeekRow } from './api.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** '2026-11-16' -> '16 Nov', read from the string so the time zone cannot shift it. */
export function dayMonth(iso: string): string {
  const [, month, day] = iso.slice(0, 10).split('-');
  return `${Number(day)} ${MONTHS[Number(month) - 1] ?? ''}`;
}

/**
 * A moment ('2026-11-16T19:30:00Z') as the reader's own calendar day. Unlike a week's
 * start, which is already a date, a meeting held just after midnight in India is still
 * the previous day in UTC, and the table should show the day people remember.
 */
export function localDayMonth(isoTimestamp: string): string {
  const d = new Date(isoTimestamp);
  return `${d.getDate()} ${MONTHS[d.getMonth()] ?? ''}`;
}

export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

export function StatTile({ label, value, note }: { label: string; value: string; note?: string }): JSX.Element {
  return (
    <div className="rounded-2xl border border-edge bg-ink-panel p-4 shadow-sm">
      <p className="text-xs text-fg-mid">{label}</p>
      <p className="mt-1 text-[28px] font-medium leading-none tabular-nums text-fg-bright">{value}</p>
      {note !== undefined && <p className="mt-2 text-xs text-fg-faint">{note}</p>}
    </div>
  );
}

const CHART_HEIGHT = 120;

export function WeeklyBars({ weeks }: { weeks: WeekRow[] }): JSX.Element {
  const max = Math.max(1, ...weeks.map((w) => w.meetings));
  const everyLabel = weeks.length <= 8;
  return (
    <div>
      <div className="flex items-end gap-[2px] border-b border-edge" style={{ height: CHART_HEIGHT }}>
        {weeks.map((w) => {
          const text = `Week of ${dayMonth(w.weekStart)}: ${plural(w.meetings, 'meeting')}, ${plural(w.decisions, 'decision')}, ${plural(w.conflicts, 'conflict')}`;
          return (
            <div key={w.weekStart} className="group relative flex h-full flex-1 items-end">
              <div
                tabIndex={0}
                role="img"
                aria-label={text}
                // An empty week keeps a 2px stub, so keyboard focus has something to outline.
                className={`w-full rounded-t ${w.meetings === 0 ? 'bg-edge-strong' : 'bg-signal-info'} focus:outline focus:outline-2 focus:outline-offset-2 focus:outline-signal-info`}
                style={{ height: w.meetings === 0 ? 2 : `${(w.meetings / max) * 100}%` }}
              />
              <span
                aria-hidden="true"
                className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden -translate-x-1/2 whitespace-nowrap rounded-lg border border-edge bg-ink-panel px-2 py-1 text-[11px] text-fg-body shadow-sm group-focus-within:block group-hover:block"
              >
                {text}
              </span>
            </div>
          );
        })}
      </div>
      <div className="mt-1 flex gap-[2px]" aria-hidden="true">
        {weeks.map((w, i) => (
          <span key={w.weekStart} className="flex-1 truncate text-center text-[11px] text-fg-faint">
            {everyLabel || i % 2 === 0 ? dayMonth(w.weekStart) : ''}
          </span>
        ))}
      </div>
      <table className="sr-only">
        <caption>Meetings per week</caption>
        <thead>
          <tr><th>Week</th><th>Meetings</th><th>Decisions</th><th>Conflicts</th></tr>
        </thead>
        <tbody>
          {weeks.map((w) => (
            <tr key={w.weekStart}>
              <td>{dayMonth(w.weekStart)}</td><td>{w.meetings}</td><td>{w.decisions}</td><td>{w.conflicts}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function HorizontalBars({
  rows,
}: {
  rows: Array<{ label: string; value: number; display: string }>;
}): JSX.Element {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="space-y-[2px]">
      {rows.map((r) => (
        <li key={r.label} className="grid grid-cols-[7rem_1fr_3rem] items-center gap-3 text-[13px]">
          <span aria-hidden="true" className="truncate text-fg-body">{r.label}</span>
          <span aria-hidden="true" className="block h-3">
            <span className="block h-full rounded-r bg-signal-info" style={{ width: `${(r.value / max) * 100}%` }} />
          </span>
          <span aria-hidden="true" className="text-right tabular-nums text-fg-mid">{r.display}</span>
          <span className="sr-only">{`${r.label}: ${r.display}`}</span>
        </li>
      ))}
    </ul>
  );
}
