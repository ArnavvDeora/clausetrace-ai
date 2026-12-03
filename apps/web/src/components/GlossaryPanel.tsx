// apps/web/src/components/GlossaryPanel.tsx
import { useCallback, useEffect, useState, type FormEvent, type JSX, type ReactNode } from 'react';
import { BookA } from 'lucide-react';
import { addGlossaryTerm, fetchGlossary, updateGlossaryTerm, type Glossary, type GlossaryTerm } from '../api.js';
import { useCan } from '../session.js';

const splitSpellings = (s: string): string[] => s.split(',').map((x) => x.trim()).filter(Boolean);
const button =
  'rounded-lg border border-line px-2 py-1 text-[12px] hover:bg-panel disabled:cursor-not-allowed disabled:opacity-50';

/**
 * The team's own words (spec §3). Suggestions come from uploads and closed meetings and
 * are never accepted on their own; accepted terms are sent to live transcription (most
 * used first, up to the cap), their sounds-like spellings are repaired in this team's
 * transcripts, and the notes spell them as written.
 */
export function GlossaryPanel({ apiUrl, orgId }: { apiUrl: string; orgId: string }): JSX.Element {
  const can = useCan('member');
  const [glossary, setGlossary] = useState<Glossary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [newTerm, setNewTerm] = useState('');
  const [newSpellings, setNewSpellings] = useState('');

  const reload = useCallback(() => {
    void fetchGlossary(apiUrl, orgId)
      .then((g) => {
        setGlossary(g);
        setLoadFailed(false);
      })
      // A glossary that could not be read is an error, never an empty glossary.
      .catch(() => setLoadFailed(true));
  }, [apiUrl, orgId]);
  useEffect(reload, [reload]);

  /** Runs a write; true only if it was saved, so a form keeps what was typed when it was not. */
  async function run(action: () => Promise<unknown>): Promise<boolean> {
    setError(null);
    let saved = true;
    try {
      await action();
    } catch (err) {
      saved = false;
      setError(err instanceof Error ? err.message : 'Could not save the glossary.');
    }
    reload();
    return saved;
  }

  async function onAdd(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (newTerm.trim() === '') return;
    const saved = await run(() => addGlossaryTerm(apiUrl, orgId, { term: newTerm.trim(), soundsLike: splitSpellings(newSpellings) }));
    if (!saved) return;
    setNewTerm('');
    setNewSpellings('');
  }

  const gate = (child: ReactNode): JSX.Element => (
    <span title={can.allowed ? undefined : can.reason} className="inline-flex">
      {child}
    </span>
  );
  const notSent = glossary?.accepted.filter((t) => !t.sent) ?? [];

  return (
    <section aria-labelledby="glossary-heading" className="space-y-4">
      <header className="flex items-center gap-2">
        <BookA className="h-4 w-4" aria-hidden />
        <h2 id="glossary-heading" className="text-[15px] font-semibold">Glossary</h2>
      </header>
      <p className="text-[13px] text-muted">
        Your team&apos;s own words. Accepted terms are sent to live transcription, repaired in your transcripts when they
        are misheard, and the most-used are spelled as written in the notes.
      </p>

      <form onSubmit={(e) => void onAdd(e)} className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col text-[12px]">
          New term
          <input aria-label="New term" value={newTerm} onChange={(e) => setNewTerm(e.target.value)} disabled={!can.allowed} className="rounded-lg border border-line px-2 py-1 text-[13px]" />
        </label>
        <label className="flex flex-col text-[12px]">
          Sounds like (comma-separated)
          <input aria-label="New term sounds like" value={newSpellings} onChange={(e) => setNewSpellings(e.target.value)} disabled={!can.allowed} className="rounded-lg border border-line px-2 py-1 text-[13px]" />
        </label>
        {gate(<button type="submit" disabled={!can.allowed} className={button}>Add term</button>)}
      </form>

      {error !== null && (
        <p role="alert" className="rounded-xl border border-signal-bad/40 bg-signal-bad/10 px-3 py-2 text-[13px] text-signal-badText">{error}</p>
      )}

      {loadFailed && (
        <p role="alert" className="rounded-xl border border-signal-bad/40 bg-signal-bad/10 px-3 py-2 text-[13px] text-signal-badText">
          Could not load the glossary.{' '}
          <button type="button" className={button} onClick={reload}>Try again</button>
        </p>
      )}

      {glossary === null ? (
        loadFailed ? null : <p className="text-[13px] text-muted">Loading the glossary…</p>
      ) : (
        <>
          <div>
            <h3 className="mb-2 text-[13px] font-medium">Suggested</h3>
            {glossary.suggested.length === 0 ? (
              <p className="text-[13px] text-muted">No suggestions. They appear after an upload or a meeting.</p>
            ) : (
              <ul className="space-y-1">
                {glossary.suggested.map((t) => (
                  <SuggestedRow key={t.id} term={t} gate={gate} disabled={!can.allowed}
                    onAccept={(term) => run(() => updateGlossaryTerm(apiUrl, orgId, t.id, { ...(term !== undefined ? { term } : {}), status: 'accepted' }))}
                    onDismiss={() => run(() => updateGlossaryTerm(apiUrl, orgId, t.id, { status: 'dismissed' }))} />
                ))}
              </ul>
            )}
          </div>

          <div>
            <h3 className="mb-2 text-[13px] font-medium">Accepted</h3>
            <p role="note" className="mb-2 rounded-xl border border-line bg-panel px-3 py-2 text-[12px]">
              Live transcription takes the {glossary.cap.terms} most-used terms (and at most {glossary.cap.tokens} tokens
              in all; a meeting&apos;s agenda items go first).
              {notSent.length > 0 && (
                <>
                  {' '}Not sent to live transcription: {notSent.map((t) => t.term).join(', ')}. They are still repaired in
                  your transcripts when they are misheard.
                </>
              )}
            </p>
            {glossary.accepted.length === 0 ? (
              <p className="text-[13px] text-muted">No accepted terms yet.</p>
            ) : (
              <ul className="space-y-1">
                {glossary.accepted.map((t) => (
                  <AcceptedRow key={t.id} term={t} gate={gate} disabled={!can.allowed}
                    onSave={(term, soundsLike) => run(() => updateGlossaryTerm(apiUrl, orgId, t.id, { term, soundsLike }))}
                    onRemove={() => run(() => updateGlossaryTerm(apiUrl, orgId, t.id, { status: 'dismissed' }))} />
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function SuggestedRow(props: {
  term: GlossaryTerm;
  disabled: boolean;
  gate: (child: ReactNode) => JSX.Element;
  onAccept: (term?: string) => Promise<boolean>;
  onDismiss: () => Promise<boolean>;
}): JSX.Element {
  const { term: t, disabled, gate } = props;
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(t.term);
  return (
    <li className="flex flex-wrap items-center gap-2 rounded-lg border border-line px-3 py-2 text-[13px]">
      {editing ? (
        <input aria-label="Term" value={value} onChange={(e) => setValue(e.target.value)} className="rounded border border-line px-2 py-0.5" />
      ) : (
        <span className="font-medium">{t.term}</span>
      )}
      <span className="text-[11px] text-muted">from {t.source === 'document' ? 'a document' : 'a meeting'} · seen {t.uses}×</span>
      <span className="ml-auto flex gap-1">
        {editing
          ? gate(<button type="button" disabled={disabled} className={button} onClick={() => void props.onAccept(value)}>Accept edited</button>)
          : gate(<button type="button" disabled={disabled} className={button} onClick={() => void props.onAccept()}>Accept</button>)}
        {!editing && gate(<button type="button" disabled={disabled} className={button} onClick={() => setEditing(true)}>Edit</button>)}
        {gate(<button type="button" disabled={disabled} className={button} aria-label={`Dismiss ${t.term}`} onClick={() => void props.onDismiss()}>Dismiss</button>)}
      </span>
    </li>
  );
}

function AcceptedRow(props: {
  term: GlossaryTerm & { sent: boolean };
  disabled: boolean;
  gate: (child: ReactNode) => JSX.Element;
  onSave: (term: string, soundsLike: string[]) => Promise<boolean>;
  onRemove: () => Promise<boolean>;
}): JSX.Element {
  const { term: t, disabled, gate } = props;
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(t.term);
  const [spellings, setSpellings] = useState(t.soundsLike.join(', '));
  /** Stays in edit mode when the write fails, and never sends an empty term. */
  function save(): void {
    const term = value.trim();
    if (term === '') return;
    void props.onSave(term, splitSpellings(spellings)).then((saved) => {
      if (saved) setEditing(false);
    });
  }
  return (
    <li className="flex flex-wrap items-center gap-2 rounded-lg border border-line px-3 py-2 text-[13px]">
      {editing ? (
        <>
          <input aria-label="Term" value={value} onChange={(e) => setValue(e.target.value)} className="rounded border border-line px-2 py-0.5" />
          <input aria-label="Sounds like" value={spellings} onChange={(e) => setSpellings(e.target.value)} className="rounded border border-line px-2 py-0.5" />
        </>
      ) : (
        <>
          <span className="font-medium">{t.term}</span>
          {t.soundsLike.length > 0 && <span className="text-[11px] text-muted">sounds like: {t.soundsLike.join(', ')}</span>}
          {!t.sent && <span className="rounded bg-panel px-1.5 text-[11px]">not sent</span>}
        </>
      )}
      <span className="ml-auto flex gap-1">
        {editing
          ? gate(<button type="button" disabled={disabled || value.trim() === ''} className={button} onClick={() => save()}>Save</button>)
          : gate(<button type="button" disabled={disabled} className={button} onClick={() => setEditing(true)}>Edit</button>)}
        {gate(<button type="button" disabled={disabled} className={button} aria-label={`Remove ${t.term}`} onClick={() => void props.onRemove()}>Remove</button>)}
      </span>
    </li>
  );
}
