import type { JSX, ReactNode } from 'react';

export type PanelStatus = 'loading' | 'empty' | 'ready' | 'error' | 'stale' | 'degraded';

export interface PanelShellProps {
  title: string;
  status: PanelStatus;
  count?: number;
  emptyMessage: string;
  errorMessage?: string;
  children: ReactNode;
}

/**
 * Every panel wears the same states, so an operator learns one vocabulary rather
 * than three. Degraded and stale still show their content — reduced quality is worth
 * saying out loud, but hiding usable results would be a lie in the other direction.
 */
export function PanelShell({
  title,
  status,
  count,
  emptyMessage,
  errorMessage,
  children,
}: PanelShellProps): JSX.Element {
  return (
    <section className="flex h-full min-h-0 flex-col" aria-label={title}>
      <header className="flex items-baseline justify-between border-b border-slate-800 px-3 py-2">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
          {count === undefined ? title : `${title} · ${count}`}
        </h2>
      </header>

      {status === 'degraded' && (
        <p
          data-testid="panel-degraded"
          className="bg-amber-950/60 px-3 py-1 text-xs text-amber-300"
        >
          ⚠ Reduced quality — running on fallback extraction.
        </p>
      )}
      {status === 'stale' && (
        <p data-testid="panel-stale" className="bg-slate-800/60 px-3 py-1 text-xs text-slate-400">
          Stale — reconnecting.
        </p>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {status === 'loading' && (
          <p data-testid="panel-loading" className="p-3 text-sm text-slate-500">
            Loading…
          </p>
        )}
        {status === 'error' && (
          <p data-testid="panel-error" className="p-3 text-sm text-rose-300">
            {errorMessage ?? 'Something went wrong.'}
          </p>
        )}
        {status === 'empty' && <p className="p-3 text-sm text-slate-500">{emptyMessage}</p>}
        {(status === 'ready' || status === 'stale' || status === 'degraded') && children}
      </div>
    </section>
  );
}
