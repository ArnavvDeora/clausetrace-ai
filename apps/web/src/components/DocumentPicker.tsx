import { useEffect, useState, type ChangeEvent, type JSX } from 'react';
import { Upload } from 'lucide-react';
import type { DocumentKind } from '@clausetrace/shared';
import { fetchDocuments, uploadDocument, type DocumentItem } from '../api.js';
import { useCan } from '../session.js';
import { KindSelect } from './KindSelect.js';

/** Pick the team's documents for a meeting, or upload one and attach it (spec §4). */
export function DocumentPicker({
  apiUrl,
  orgId,
  selected,
  onToggle,
  onUploaded,
  exclude = [],
}: {
  apiUrl: string;
  orgId: string;
  selected: string[];
  onToggle: (id: string) => void;
  onUploaded: (doc: DocumentItem) => void;
  /** Already attached: not offered again. */
  exclude?: string[];
}): JSX.Element {
  const can = useCan('member');
  const [docs, setDocs] = useState<DocumentItem[]>([]);
  const [kind, setKind] = useState<DocumentKind>('other');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tip = can.allowed ? undefined : can.reason;

  useEffect(() => {
    let cancelled = false;
    void fetchDocuments(apiUrl, orgId)
      .then((list) => !cancelled && setDocs(list))
      .catch(() => !cancelled && setDocs([]));
    return () => {
      cancelled = true;
    };
  }, [apiUrl, orgId]);

  async function onChoose(e: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file === undefined) return;
    setBusy(true);
    setError(null);
    try {
      const { document } = await uploadDocument(apiUrl, orgId, file, kind);
      setDocs((list) => [document, ...list.filter((d) => d.id !== document.id)]);
      onUploaded(document);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setBusy(false);
    }
  }

  const offered = docs.filter((d) => !exclude.includes(d.id));
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="text-[12px] text-fg-faint">Documents for this meeting (optional)</legend>
      {offered.map((d) => (
        <label
          key={d.id}
          className="flex items-center gap-2 text-[12px] text-fg-body"
        >
          <input
            type="checkbox"
            aria-label={d.filename}
            checked={selected.includes(d.id)}
            disabled={!can.allowed}
            title={tip}
            onChange={() => onToggle(d.id)}
          />
          {d.filename}
        </label>
      ))}
      <div className="flex items-center gap-2">
        <KindSelect
          label="Kind for the upload"
          value={kind}
          onChange={setKind}
          disabled={!can.allowed}
          title={tip}
        />
        <label
          className="inline-flex cursor-pointer items-center gap-1 text-[12px] text-signal-info"
          title={tip}
        >
          <Upload className="size-3.5" aria-hidden="true" />
          {busy ? 'Uploading…' : 'Upload and attach'}
          <input
            type="file"
            aria-label="Upload and attach"
            className="sr-only"
            accept=".pdf,.docx,.md,.markdown,.txt"
            disabled={!can.allowed || busy}
            onChange={(e) => void onChoose(e)}
          />
        </label>
      </div>
      {error !== null && (
        <p
          role="alert"
          className="text-[12px] text-signal-badText"
        >
          {error}
        </p>
      )}
    </fieldset>
  );
}
