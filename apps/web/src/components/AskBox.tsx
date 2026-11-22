import { useState, type JSX } from 'react';
import { Send } from 'lucide-react';
import type { Answer } from '../api.js';

interface Asked {
  id: number;
  question: string;
  answer: Answer | null;
}

/**
 * A question to the team's memory, answered with the sources it rests on. Answers
 * stack newest first above the box, so an earlier one is still there to point at.
 * `pinned` is the copilot's layout: answers scroll, the box stays at the bottom.
 */
export function AskBox({
  ask,
  pinned = false,
}: {
  ask: (question: string) => Promise<Answer>;
  pinned?: boolean;
}): JSX.Element {
  const [question, setQuestion] = useState('');
  const [history, setHistory] = useState<Asked[]>([]);
  const busy = history.some((h) => h.answer === null);

  const answers =
    history.length === 0 ? null : (
      <div className="flex flex-col gap-2">
        <h3 className="text-[11px] font-semibold uppercase tracking-label text-fg-faint">Memory Q&amp;A</h3>
        {history.map((h) => (
          <div key={h.id} className="flex flex-col gap-1 rounded-xl border border-edge bg-ink-sunken p-2.5 text-xs">
            <p className="font-semibold text-fg-bright">Q: {h.question}</p>
            {h.answer === null ? (
              <p className="text-fg-faint">Asking…</p>
            ) : (
              <>
                <p className="text-[13px] leading-relaxed text-fg-body">{h.answer.answer}</p>
                {h.answer.citations.map((c) => (
                  <span key={c.docId} className="font-mono text-[10.5px] text-signal-info">
                    [{c.n}] {c.title} · {c.date}
                  </span>
                ))}
              </>
            )}
          </div>
        ))}
      </div>
    );

  const form = (
    <form
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        const q = question.trim();
        if (q === '' || busy) return;
        const id = Date.now();
        setHistory((h) => [{ id, question: q, answer: null }, ...h]);
        setQuestion('');
        const settle = (answer: Answer): void =>
          setHistory((h) => h.map((x) => (x.id === id ? { ...x, answer } : x)));
        void ask(q)
          .then(settle)
          .catch(() => settle({ answer: 'Memory could not be reached.', citations: [], answeredBy: 'retrieval' }));
      }}
      className="flex items-center gap-2 rounded-xl border border-edge-strong bg-ink-sunken px-2.5 py-1.5 focus-within:ring-2 focus-within:ring-signal-info/40"
    >
      <input
        aria-label="Ask your team's memory"
        value={question}
        onChange={(e) => setQuestion(e.target.value)}
        placeholder="Ask team memory — e.g. what did we decide about sessions?"
        className="min-w-0 flex-1 bg-transparent py-1 text-[13px] text-fg-bright placeholder:text-fg-faint focus:outline-none"
      />
      <button
        type="submit"
        disabled={busy}
        aria-label="Ask"
        className="rounded-lg p-1.5 text-signal-info hover:bg-ink-raised disabled:opacity-50"
      >
        <Send className="size-3.5" />
      </button>
    </form>
  );

  if (pinned) {
    return (
      <div className="flex flex-col gap-2">
        {answers !== null && <div className="max-h-64 overflow-y-auto">{answers}</div>}
        {form}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-edge bg-ink-panel p-3">
      {form}
      {answers}
    </div>
  );
}
