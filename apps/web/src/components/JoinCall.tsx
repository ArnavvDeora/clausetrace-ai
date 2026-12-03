import { useState, type JSX } from 'react';
import { Radio, Sparkles } from 'lucide-react';
import { useCan } from '../session.js';
import { DocumentPicker } from './DocumentPicker.js';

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
  unknown_document: 'One of the chosen documents is no longer in your team. Untick it and try again.',
  too_many_documents: 'A meeting can have at most 10 documents.',
};

const MAX_DOCUMENTS = 10;

/** "a; b ; c" → ["a","b","c"], at most the twelve items the api accepts. */
export function parseAgenda(text: string): string[] {
  return text
    .split(';')
    .map((t) => t.trim())
    .filter((t) => t !== '')
    .slice(0, 12);
}

/**
 * Sends ClauseTrace into a call the team is already holding. The bot joins as
 * "ClauseTrace" and, like any guest, waits to be let in. An agenda given here is
 * tracked from the first line said.
 */
export function JoinCall({
  start,
  onStarted,
  documents,
}: {
  start: (input: {
    title: string;
    meetingUrl: string;
    agenda?: string[];
    documentIds?: string[];
  }) => Promise<string>;
  onStarted: (meetingId: string) => void;
  documents?: { apiUrl: string; orgId: string };
}): JSX.Element {
  const can = useCan('member');
  const [link, setLink] = useState('');
  const [title, setTitle] = useState('');
  const [agenda, setAgenda] = useState('');
  const [documentIds, setDocumentIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const platform = platformName(link.trim());
  const field =
    'w-full rounded-xl border border-edge bg-ink-sunken px-3 py-2 text-xs text-fg placeholder:text-fg-faint focus:border-signal-info focus:outline-none';

  return (
    <section
      aria-label="Add ClauseTrace to a meeting"
      className="flex flex-col gap-3 rounded-2xl border border-edge bg-ink-panel p-5 shadow-sm"
    >
      <h2 className="flex items-center gap-2 text-base font-semibold text-fg-bright">
        <Sparkles className="size-4 text-signal-info" aria-hidden="true" />
        Add ClauseTrace to a meeting
      </h2>
      <form
        className="flex flex-col gap-2.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (platform === null || busy) return;
          setBusy(true);
          setError(null);
          const items = parseAgenda(agenda);
          void start({
            title: title.trim() || `${platform} meeting`,
            meetingUrl: link.trim(),
            ...(items.length > 0 ? { agenda: items } : {}),
            ...(documentIds.length > 0 ? { documentIds } : {}),
          })
            .then(onStarted)
            .catch((err: unknown) => {
              const code = err instanceof Error ? err.message : String(err);
              setError(REASONS[code] ?? `ClauseTrace could not join: ${code}`);
            })
            .finally(() => setBusy(false));
        }}
      >
        <div className="flex flex-col gap-2.5 sm:flex-row">
          <label className="flex-1">
            <span className="sr-only">Meeting link</span>
            <input
              value={link}
              onChange={(e) => setLink(e.target.value)}
              placeholder="Paste a Google Meet, Zoom or Microsoft Teams link…"
              className="w-full rounded-xl border border-edge-strong bg-ink-sunken px-3.5 py-2.5 text-sm text-fg placeholder:text-fg-faint focus:outline-none focus:ring-2 focus:ring-signal-info/40"
            />
          </label>
          <button
            type="submit"
            disabled={platform === null || busy || !can.allowed}
            title={can.allowed ? undefined : can.reason}
            className="flex items-center justify-center gap-2 rounded-xl bg-signal-info px-5 py-2.5 text-sm font-medium text-ink hover:bg-signal-info/90 disabled:opacity-40"
          >
            <Radio className="size-4" aria-hidden="true" />
            {busy ? 'Sending…' : 'Send ClauseTrace'}
          </button>
        </div>
        {link.trim() !== '' && (
          <p className={`text-[12px] ${platform ? 'text-signal-ok' : 'text-signal-warn'}`}>
            {platform ? `${platform} meeting` : 'Paste a Zoom, Google Meet or Teams link.'}
          </p>
        )}
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <label>
            <span className="sr-only">What is it about?</span>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="What is it about? (e.g. Checkout latency triage)"
              maxLength={200}
              className={field}
            />
          </label>
          <label>
            <span className="sr-only">Agenda (optional)</span>
            <input
              value={agenda}
              onChange={(e) => setAgenda(e.target.value)}
              placeholder="Optional agenda — separate items with ;"
              className={field}
            />
          </label>
        </div>
        {documents !== undefined && (
          <DocumentPicker
            apiUrl={documents.apiUrl}
            orgId={documents.orgId}
            selected={documentIds}
            max={MAX_DOCUMENTS}
            onToggle={(id) =>
              setDocumentIds((ids) =>
                ids.includes(id)
                  ? ids.filter((x) => x !== id)
                  : ids.length >= MAX_DOCUMENTS
                    ? ids
                    : [...ids, id],
              )
            }
            onUploaded={(doc) =>
              setDocumentIds((ids) =>
                ids.includes(doc.id) || ids.length >= MAX_DOCUMENTS ? ids : [...ids, doc.id],
              )
            }
          />
        )}
        <p className="text-[12px] text-fg-faint">
          Then admit &ldquo;ClauseTrace&rdquo; from the lobby when it asks to join.
        </p>
        {error !== null && (
          <p role="alert" className="text-[13px] text-signal-badText">
            {error}
          </p>
        )}
      </form>
    </section>
  );
}
