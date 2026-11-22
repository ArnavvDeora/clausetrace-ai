import type { JSX, ReactNode } from 'react';

export type PanelStatus = 'loading' | 'empty' | 'ready' | 'error' | 'stale' | 'degraded';

export interface PanelShellProps {
  title: string;
  status: PanelStatus;
  count?: number;
  /** A second line of orientation in the panel header. */
  subtitle?: string;
  /** Raises the panel's border and header above its neighbours (§8.1). */
  prominent?: boolean;
  /**
   * Drawn inside a card that already frames it (a tab): no border and no header,
   * but the same loading, empty and error states. The flags move into the body.
   */
  bare?: boolean;
  emptyMessage: string;
  errorMessage?: string;
  /** Replaces the plain degraded banner when a panel knows what actually degraded. */
  degradedMessage?: string;
  children: ReactNode;
}

/** Header chips, so stale and degraded read as a property of the panel rather than
 *  as content that pushed the real content down. */
function Flag({ testId, children }: { testId: string; children: string }): JSX.Element {
  return (
    <span
      data-testid={testId}
      className="rounded-full border border-signal-warn/40 bg-signal-warn/10 px-2 py-0.5 text-[10.5px] font-medium text-signal-warn"
    >
      {children}
    </span>
  );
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
  subtitle,
  prominent = false,
  bare = false,
  emptyMessage,
  errorMessage,
  degradedMessage,
  children,
}: PanelShellProps): JSX.Element {
  return (
    <section
      aria-label={title}
      className={`flex h-full min-h-0 flex-col overflow-hidden ${
        bare
          ? ''
          : `rounded-2xl bg-ink-panel shadow-sm ${prominent ? 'border border-edge-strong' : 'border border-edge'}`
      }`}
    >
      {bare && (status === 'stale' || status === 'degraded') && (
        <div className="flex flex-none justify-end px-4 pt-2">
          {status === 'stale' && <Flag testId="panel-stale">Stale · may be out of date</Flag>}
          {status === 'degraded' && <Flag testId="panel-degraded">{degradedMessage ?? 'Reduced quality'}</Flag>}
        </div>
      )}
      {!bare && (
        <header className="flex flex-none items-center gap-2.5 border-b border-edge px-4 py-2.5">
          <h2 className="text-xs font-semibold text-fg-bright">
            {count === undefined ? title : `${title} · ${count}`}
          </h2>
          {subtitle !== undefined && (
            <span className="hidden text-[11px] text-fg-faint lg:inline">{subtitle}</span>
          )}

          <span className="flex-1" />

          {status === 'stale' && <Flag testId="panel-stale">Stale · may be out of date</Flag>}
          {status === 'degraded' && <Flag testId="panel-degraded">{degradedMessage ?? 'Reduced quality'}</Flag>}
        </header>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {status === 'loading' && (
          <p data-testid="panel-loading" className="p-4 text-sm text-fg-faint">
            Loading…
          </p>
        )}
        {status === 'error' && (
          <div
            data-testid="panel-error"
            className="flex h-full flex-col items-center justify-center gap-2.5 p-10 text-center"
          >
            <span className="flex size-8 items-center justify-center rounded-full border border-signal-bad/50 font-mono text-[15px] font-semibold text-signal-bad">
              !
            </span>
            <p className="text-[15px] font-medium text-signal-badText">
              {errorMessage ?? 'Something went wrong.'}
            </p>
          </div>
        )}
        {status === 'empty' && (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
            <p className="max-w-[19rem] text-[13px] leading-relaxed text-fg-faint">{emptyMessage}</p>
          </div>
        )}
        {(status === 'ready' || status === 'stale' || status === 'degraded') && children}
      </div>
    </section>
  );
}
