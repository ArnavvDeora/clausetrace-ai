import { useEffect, useState, type JSX } from 'react';
import { FileText, X } from 'lucide-react';
import { documentKindLabel } from '@clausetrace/shared';
import { attachDocument, detachDocument, fetchMeetingDocuments, type MeetingDocument } from '../api.js';
import { useCan } from '../session.js';
import { DocumentPicker } from './DocumentPicker.js';

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** What this meeting was given to read: the brief, conflict checks and suggestions use it (spec §4). */
export function MeetingDocuments({
  apiUrl,
  orgId,
  meetingId,
}: {
  apiUrl: string;
  orgId: string;
  meetingId: string;
}): JSX.Element | null {
  const can = useCan('member');
  const tip = can.allowed ? undefined : can.reason;
  const [docs, setDocs] = useState<MeetingDocument[] | null>(null);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    void fetchMeetingDocuments(apiUrl, meetingId)
      .then((list) => !cancelled && setDocs(list))
      .catch(() => !cancelled && setError('Could not load the attached documents.'));
    return () => {
      cancelled = true;
    };
  }, [apiUrl, meetingId]);

  const attach = (id: string): void => {
    setError(null);
    void attachDocument(apiUrl, meetingId, id)
      .then((list) => {
        setDocs(list);
        setPicking(false);
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Could not attach it.'));
  };

  const detach = (id: string): void => {
    setError(null);
    void detachDocument(apiUrl, meetingId, id)
      .then(() => setDocs((l) => l?.filter((x) => x.id !== id) ?? null))
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Could not detach it.'));
  };

  if (docs === null && error === null) return null;
  const list = docs ?? [];
  return (
    <section
      aria-label="Meeting documents"
      className="flex flex-col gap-2 rounded-2xl border border-edge bg-ink-panel px-4 py-3"
    >
      <div className="flex items-center justify-between">
        <h2 className="text-[11px] font-semibold uppercase tracking-label text-fg-faint">Documents</h2>
        <button
          type="button"
          disabled={!can.allowed || docs === null}
          title={tip}
          onClick={() => setPicking((p) => !p)}
          className="text-[11px] text-signal-info hover:underline disabled:opacity-40"
        >
          Attach a document
        </button>
      </div>
      {docs !== null && list.length === 0 && <p className="text-[12px] text-fg-faint">None attached.</p>}
      {list.map((d) => (
        <article key={d.id} className="flex flex-col gap-0.5">
          <div className="flex items-center gap-2 text-[12.5px] text-fg-body">
            <FileText className="size-3.5 flex-none text-fg-faint" aria-hidden="true" />
            <span>{d.filename}</span>
            <span className="rounded-full bg-ink-chip px-1.5 text-[10.5px] text-fg-mid">
              {capital(documentKindLabel(d.kind))}
            </span>
            <button
              type="button"
              aria-label={`Detach ${d.filename}`}
              disabled={!can.allowed}
              title={tip}
              onClick={() => detach(d.id)}
              className="ml-auto text-fg-faint hover:text-fg-mid disabled:opacity-40"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </div>
          {(d.summary ?? d.excerpt) && <p className="text-[11.5px] text-fg-mid">{d.summary ?? d.excerpt}</p>}
        </article>
      ))}
      {picking && docs !== null && (
        <DocumentPicker
          apiUrl={apiUrl}
          orgId={orgId}
          selected={[]}
          exclude={list.map((d) => d.id)}
          onToggle={attach}
          onUploaded={(doc) => attach(doc.id)}
        />
      )}
      {error !== null && (
        <p role="alert" className="text-[12px] text-signal-badText">
          {error}
        </p>
      )}
    </section>
  );
}
