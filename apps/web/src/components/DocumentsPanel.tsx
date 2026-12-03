import { useEffect, useState, type ChangeEvent, type JSX } from 'react';
import { FileText, Trash2, Upload } from 'lucide-react';
import type { DocumentKind } from '@clausetrace/shared';
import { deleteDocument, fetchDocuments, setDocumentKind, uploadDocument, type DocumentItem } from '../api.js';
import { KindSelect } from './KindSelect.js';
import { useCan } from '../session.js';

/** The api's limit; a bigger file is refused here, before it is sent. */
const MAX_BYTES = 10 * 1024 * 1024;

const size = (bytes: number): string =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/**
 * What the team has written down, beside what it has said. Every passage becomes
 * memory: questions, suggestions and conflict warnings can cite it.
 */
export function DocumentsPanel({
  apiUrl,
  orgId,
  onCountChange,
}: {
  apiUrl: string;
  orgId: string;
  /** Told whenever the list changes, so the sidebar's count keeps up. */
  onCountChange?: (count: number) => void;
}): JSX.Element {
  const can = useCan('member');
  const [docs, setDocs] = useState<DocumentItem[] | null>(null);
  const count = docs?.length ?? null;
  useEffect(() => {
    if (count !== null) onCountChange?.(count);
  }, [count, onCountChange]);
  const [uploadKind, setUploadKind] = useState<DocumentKind>('other');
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
      const { document } = await uploadDocument(apiUrl, orgId, file, uploadKind);
      setDocs((list) => [document, ...(list ?? []).filter((d) => d.id !== document.id)]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setBusy(false);
    }
  }

  async function onKind(id: string, kind: DocumentKind): Promise<void> {
    setError(null);
    try {
      const updated = await setDocumentKind(apiUrl, orgId, id, kind);
      setDocs((list) => list?.map((x) => (x.id === id ? { ...x, kind: updated.kind } : x)) ?? null);
    } catch {
      setError('Could not change the kind. Try again.');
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
    <section id="documents" aria-label="Documents" className="flex flex-col gap-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-fg-bright">
            Team documents{docs !== null ? ` · ${docs.length}` : ''}
          </h1>
          <p className="mt-0.5 max-w-xl text-xs text-fg-mid">
            Split into passages and embedded on this server — no AI model reads them at upload. Questions cite them,
            and live meetings are warned when a decision contradicts one.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <KindSelect
            label="Kind for new uploads"
            value={uploadKind}
            onChange={setUploadKind}
            disabled={!can.allowed}
            title={can.allowed ? undefined : can.reason}
          />
          {/* The title sits on a wrapper that keeps pointer events: the disabled label has none. */}
          <span title={can.allowed ? undefined : can.reason} className="inline-flex">
            <label
              className={`inline-flex cursor-pointer items-center gap-2 rounded-full bg-signal-info px-4 py-2 text-xs font-medium text-ink hover:bg-signal-info/90 ${
                busy || !can.allowed ? 'pointer-events-none opacity-60' : ''
              }`}
            >
              <Upload className="size-3.5" aria-hidden="true" />
              {busy ? 'Reading…' : 'Upload document (.pdf / .docx / .md / .txt)'}
              <input
                type="file"
                aria-label="Upload a document"
                accept=".pdf,.docx,.md,.markdown,.txt"
                className="sr-only"
                disabled={busy || !can.allowed}
                onChange={(e) => void onChoose(e)}
              />
            </label>
          </span>
        </div>
      </header>
      {error !== null && (
        <p role="alert" className="rounded-xl border border-signal-bad/40 bg-signal-bad/10 px-3 py-2 text-[13px] text-signal-badText">
          {error}
        </p>
      )}
      {docs !== null && docs.length === 0 && (
        <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-edge-strong p-10 text-center">
          <FileText className="size-8 text-signal-info" aria-hidden="true" />
          <p className="text-sm font-semibold text-fg-bright">Upload a policy document</p>
          <p className="max-w-md text-sm text-fg-mid">
            No documents yet. Add a policy, runbook or spec (PDF, Word, Markdown or text, up to 10 MB) and ClauseTrace
            will hold meetings to it: questions cite it, and a decision that contradicts it is flagged live.
          </p>
        </div>
      )}
      <div className="flex flex-col gap-3">
        {docs?.map((d) => (
          <div
            key={d.id}
            id={`document-${d.id}`}
            className="flex items-start justify-between gap-4 rounded-2xl border border-edge bg-ink-panel p-4 shadow-sm"
          >
            <span className="flex min-w-0 flex-col gap-1.5">
              <span className="flex flex-wrap items-center gap-2">
                <FileText className="size-4 flex-none text-signal-info" aria-hidden="true" />
                <span className="text-sm font-semibold text-fg-bright">{d.filename}</span>
                <KindSelect
                  label={`Kind of ${d.filename}`}
                  value={d.kind}
                  disabled={!can.allowed}
                  title={can.allowed ? undefined : can.reason}
                  onChange={(kind) => void onKind(d.id, kind)}
                />
                <span className="rounded-full bg-ink-chip px-2 py-0.5 text-[11px] text-fg-mid">
                  {kindOf(d)} · {size(d.bytes)} · {d.passages} passages
                  {d.pages !== null ? ` · ${d.pages} pages` : ''}
                </span>
              </span>
              {d.excerpt ? (
                <span className="text-xs leading-relaxed text-fg-mid">{d.excerpt}</span>
              ) : null}
            </span>
            <button
              type="button"
              aria-label={`Remove ${d.filename}`}
              title={can.allowed ? 'Remove the document and everything it taught ClauseTrace' : can.reason}
              disabled={!can.allowed}
              className="flex-none rounded-xl p-2 text-fg-mid hover:bg-ink-chip hover:text-signal-bad disabled:cursor-not-allowed disabled:opacity-40"
              onClick={() => void onRemove(d.id)}
            >
              <Trash2 className="size-4" />
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}

/** "PDF", "Word", "Markdown" or "Text": what a person calls the file, not its mime type. */
export function kindOf(d: Pick<DocumentItem, 'mime' | 'filename'>): string {
  const name = d.filename.toLowerCase();
  if (d.mime === 'application/pdf' || name.endsWith('.pdf')) return 'PDF';
  if (name.endsWith('.docx') || d.mime.includes('wordprocessingml')) return 'Word';
  if (name.endsWith('.md') || name.endsWith('.markdown') || d.mime === 'text/markdown') return 'Markdown';
  return 'Text';
}
