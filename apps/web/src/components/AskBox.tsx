import { useState, type JSX } from 'react';
import type { Answer } from '../api.js';

/** A question to the team's memory, answered with the sources it rests on. */
export function AskBox({ ask }: { ask: (question: string) => Promise<Answer> }): JSX.Element {
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <div className="flex flex-col gap-2 rounded border border-edge bg-ink-panel px-4 py-3">
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          const q = question.trim();
          if (q === '' || busy) return;
          setBusy(true);
          void ask(q)
            .then(setAnswer)
            .catch(() =>
              setAnswer({ answer: 'Memory could not be reached.', citations: [], answeredBy: 'retrieval' }),
            )
            .finally(() => setBusy(false));
        }}
        className="flex gap-2"
      >
        <input
          aria-label="Ask your team's memory"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Ask your team's memory — e.g. what did we decide about sessions?"
          className="min-w-0 flex-1 rounded border border-edge bg-ink px-3 py-2 text-[13px] text-fg-bright placeholder:text-fg-faint"
        />
        <button
          type="submit"
          disabled={busy}
          className="rounded bg-signal-info px-3 py-2 text-xs font-semibold text-ink disabled:opacity-50"
        >
          {busy ? 'Asking…' : 'Ask'}
        </button>
      </form>
      {answer !== null && (
        <div className="flex flex-col gap-1.5">
          <p className="text-[14px] leading-relaxed text-fg-body">{answer.answer}</p>
          {answer.citations.map((c) => (
            <span key={c.docId} className="font-mono text-[11px] text-fg-faint">
              [{c.n}] {c.title} · {c.date}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
