import { useState, type JSX } from 'react';

const PLATFORMS: Array<{ test: (host: string) => boolean; name: string }> = [
  { test: (h) => h === 'meet.google.com', name: 'Google Meet' },
  { test: (h) => h === 'teams.microsoft.com' || h === 'teams.live.com' || h.endsWith('.teams.microsoft.com'), name: 'Microsoft Teams' },
  { test: (h) => h === 'zoom.us' || h.endsWith('.zoom.us'), name: 'Zoom' },
];

/** Mirrors the api's check, so a wrong link is caught as it is pasted. */
function platformName(link: string): string | null {
  try {
    const url = new URL(link);
    if (url.protocol !== 'https:') return null;
    return PLATFORMS.find((p) => p.test(url.hostname.toLowerCase()))?.name ?? null;
  } catch {
    return null;
  }
}

const REASONS: Record<string, string> = {
  recall_not_configured: 'Joining Meet and Teams calls is not set up on this server yet.',
  unsupported_meeting_link: 'That link is not a Zoom, Google Meet or Teams meeting.',
  forbidden: 'Your link to this dashboard cannot start meetings.',
};

/**
 * Sends ClauseTrace into a call the team is already holding. The bot joins as
 * "ClauseTrace" and, like any guest, waits to be let in.
 */
export function JoinCall({
  start,
  onStarted,
}: {
  start: (input: { title: string; meetingUrl: string }) => Promise<string>;
  onStarted: (meetingId: string) => void;
}): JSX.Element {
  const [link, setLink] = useState('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const platform = platformName(link.trim());

  return (
    <section aria-label="Add ClauseTrace to a meeting" className="flex flex-col gap-3 rounded border border-signal-info/40 bg-ink-panel px-5 py-4">
      <h2 className="font-mono text-[11px] font-semibold uppercase tracking-badge text-fg-faint">
        Add ClauseTrace to a meeting
      </h2>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (platform === null || busy) return;
          setBusy(true);
          setError(null);
          void start({ title: title.trim() || `${platform} meeting`, meetingUrl: link.trim() })
            .then(onStarted)
            .catch((err: unknown) => {
              const code = err instanceof Error ? err.message : String(err);
              setError(REASONS[code] ?? `ClauseTrace could not join: ${code}`);
            })
            .finally(() => setBusy(false));
        }}
      >
        <label className="flex flex-col gap-1 text-[12px] text-fg-label">
          Meeting link
          <input
            value={link}
            onChange={(e) => setLink(e.target.value)}
            placeholder="https://meet.google.com/abc-defg-hij"
            className="rounded border border-edge-soft bg-ink-sunken px-3 py-2 text-[14px] text-fg placeholder:text-fg-ghost focus:border-edge-strong focus:outline-none"
          />
        </label>
        {link.trim() !== '' && (
          <p className={`text-[12px] ${platform ? 'text-signal-ok' : 'text-signal-warn'}`}>
            {platform ? `${platform} meeting` : 'Paste a Zoom, Google Meet or Teams link.'}
          </p>
        )}
        <label className="flex flex-col gap-1 text-[12px] text-fg-label">
          What is it about?
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Login rework"
            maxLength={200}
            className="rounded border border-edge-soft bg-ink-sunken px-3 py-2 text-[14px] text-fg placeholder:text-fg-ghost focus:border-edge-strong focus:outline-none"
          />
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={platform === null || busy}
            className="rounded bg-signal-info px-4 py-2 text-[13px] font-semibold text-ink disabled:opacity-40"
          >
            {busy ? 'Sending…' : 'Send ClauseTrace'}
          </button>
          <span className="text-[12px] text-fg-dim">
            Then admit &ldquo;ClauseTrace&rdquo; from the lobby when it asks to join.
          </span>
        </div>
        {error !== null && <p className="text-[13px] text-signal-badText">{error}</p>}
      </form>
    </section>
  );
}
