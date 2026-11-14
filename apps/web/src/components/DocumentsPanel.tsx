import { useEffect, useState, type ChangeEvent, type JSX } from 'react';
import { deleteDocument, fetchDocuments, uploadDocument, type DocumentItem } from '../api.js';

/** The api's limit; a bigger file is refused here, before it is sent. */
const MAX_BYTES = 10 * 1024 * 1024;

const size = (bytes: number): string =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/**
 * What the team has written down, beside what it has said. Every passage becomes
 * memory: questions, suggestions and conflict warnings can cite it.
 */
export function DocumentsPanel({ apiUrl, orgId }: { apiUrl: string; orgId: string }): JSX.Element {
  const [docs, setDocs] = useState<DocumentItem[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchDocuments(apiUrl, orgId)
      .then((list) => {
        if (!cancelled) setDocs(list);
      })
      .catch(() => {
        if (!cancelled) setDocs([]);
      });
    return () => {
      cancelled = true;
    };
  }, [apiUrl, orgId]);

  // A graph document node links to #document-<id>; once the list is drawn, bring that row into view.
  const loaded = docs !== null;
  useEffect(() => {
    if (!loaded) return;
    const hash = window.location.hash;
    if (!/^#document-[\w-]+$/.test(hash)) return;
    const row = document.getElementById(hash.slice(1));
    if (row !== null && typeof row.scrollIntoView === 'function') row.scrollIntoView();
  }, [loaded]);

  async function onChoose(e: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > MAX_BYTES) {
      setError('Files can be up to 10 MB.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { document } = await uploadDocument(apiUrl, orgId, file);
      setDocs((list) => [document, ...(list ?? []).filter((d) => d.id !== document.id)]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setBusy(false);
    }
  }

  async function onRemove(id: string): Promise<void> {
    setError(null);
    try {
      await deleteDocument(apiUrl, orgId, id);
      setDocs((list) => (list ?? []).filter((d) => d.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove the document.');
    }
  }

  return (
    <section id="documents" aria-label="Documents" className="flex flex-col gap-3">
      <h2 className="font-mono text-[11px] font-semibold uppercase tracking-badge text-fg-faint">
        Documents{docs !== null ? ` · ${docs.length}` : ''}
      </h2>
      <label className="flex cursor-pointer flex-col gap-1 rounded border border-dashed border-edge-strong bg-ink-panel px-4 py-4 text-[14px] text-fg-body hover:border-signal-info">
        <span>{busy ? 'Reading…' : 'Upload a document: PDF, Word, Markdown or text, up to 10 MB'}</span>
        <span className="text-[12px] text-fg-faint">ClauseTrace will cite it in answers and warn when a meeting contradicts it.</span>
        <input
          type="file"
          aria-label="Upload a document"
          accept=".pdf,.docx,.md,.markdown,.txt"
          className="sr-only"
          disabled={busy}
          onChange={(e) => void onChoose(e)}
        />
      </label>
      {error !== null && (
        <p role="alert" className="text-[13px] text-signal-bad">
          {error}
        </p>
      )}
      {docs?.map((d) => (
        <div key={d.id} id={`document-${d.id}`} className="flex items-center gap-3 rounded border border-edge bg-ink-panel px-4 py-2.5">
          <span className="text-[15px] text-fg-bright">{d.filename}</span>
          <span className="font-mono text-[11px] text-fg-faint">
            {d.passages} passages · {d.pages !== null ? `${d.pages} pages · ` : ''}
            {size(d.bytes)}
          </span>
          <button
            type="button"
            aria-label={`Remove ${d.filename}`}
            className="ml-auto text-[12px] text-fg-mid hover:text-signal-bad"
            onClick={() => void onRemove(d.id)}
          >
            Remove
          </button>
        </div>
      ))}
    </section>
  );
}
