import type { JSX, ReactNode } from 'react';
import { Sparkles } from 'lucide-react';

export const authLabel = 'flex flex-col gap-1 text-[13px] font-medium text-fg';
export const authField =
  'rounded-xl border border-edge bg-ink-sunken px-3 py-2 text-[14px] text-fg placeholder:text-fg-faint focus:border-signal-info focus:outline-none';
export const authButton =
  'mt-1 rounded-xl bg-signal-info px-4 py-2.5 text-sm font-medium text-ink hover:bg-signal-info/90 disabled:opacity-50';
export const authError = 'rounded-xl border border-signal-bad/40 bg-signal-bad/10 px-3 py-2 text-[13px] text-signal-badText';

/** The signed-out pages: one centred card, no sidebar (there is no team to show yet). */
export function AuthCard({ title, children }: { title: string; children: ReactNode }): JSX.Element {
  return (
    <div className="flex min-h-screen items-center justify-center bg-ink px-4 text-fg">
      <div className="w-full max-w-sm rounded-2xl border border-edge bg-ink-panel p-6 shadow-sm">
        <div className="mb-4 flex items-center gap-2 text-[15px] font-semibold text-fg-bright">
          <span className="flex size-7 items-center justify-center rounded-xl bg-gradient-to-br from-[#1A73E8] to-[#8B5CF6] text-white">
            <Sparkles className="size-4" aria-hidden="true" />
          </span>
          ClauseTrace
        </div>
        <h1 className="mb-2 text-[20px] font-semibold text-fg-bright">{title}</h1>
        {children}
      </div>
    </div>
  );
}
