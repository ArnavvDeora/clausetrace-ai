import { useIncidentStore } from '../store/incidentStore.js';

export function TranscriptPanel(): JSX.Element {
  const segments = useIncidentStore((s) => s.segments);

  if (segments.length === 0) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-slate-500">
        No transcript yet — waiting for audio.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2 overflow-y-auto p-3">
      {segments.map((s) => (
        <div key={s.segmentId} className="flex gap-3 text-sm">
          <span className="w-14 shrink-0 text-xs text-slate-500">{s.speaker ?? '—'}</span>
          <span
            data-testid="segment-text"
            data-interim={String(!s.isFinal)}
            className={s.isFinal ? 'text-slate-200' : 'italic text-slate-500'}
          >
            {s.text}
          </span>
        </div>
      ))}
    </div>
  );
}
