import { useEffect, useRef, useState, type JSX } from 'react';
import type { StoredPostmortem } from '../api.js';

/** 'llm' is an implementation detail; a reader wants to know who wrote it. */
function provenance(generatedBy: string): string {
  return generatedBy === 'llm'
    ? 'Written by a model from the transcript'
    : 'Written from the template — no model was reachable';
}

function section(heading: string, body: string): string {
  return `## ${heading}\n\n${body}\n`;
}

export function toMarkdown(doc: StoredPostmortem): string {
  const parts = [
    `# ${doc.summary}\n`,
    section('Symptoms', doc.symptoms),
    section('Root cause', doc.rootCause),
    section('Resolution', doc.resolution),
  ];

  // Empty sections are omitted rather than rendered as a heading over nothing: a
  // pasted document with three blank sections reads as a system that failed.
  if (doc.timeline.length > 0) {
    parts.push(section('Timeline', doc.timeline.map((t) => `- ${t.ts} — ${t.text}`).join('\n')));
  }
  if (doc.actionItems.length > 0) {
    parts.push(section('Action items', doc.actionItems.map((a) => `- ${a}`).join('\n')));
  }
  if (doc.affectedServices.length > 0) {
    parts.push(section('Affected services', doc.affectedServices.join(', ')));
  }

  parts.push(`---\n\n_${provenance(doc.generatedBy)} · ${doc.generatedAt}_\n`);
  return parts.join('\n');
}

function Field({ heading, children }: { heading: string; children: JSX.Element | string }) {
  return (
    <section className="mb-4">
      <h3 className="mb-1 text-[10px] uppercase tracking-wide text-slate-500">{heading}</h3>
      <div className="text-sm text-slate-200">{children}</div>
    </section>
  );
}

/**
 * A modal, deliberately: a post-mortem is read after the incident rather than
 * alongside it, and this is the one place in the product where taking the whole
 * screen is the right call.
 */
export function PostmortemDialog({
  postmortem,
  onClose,
}: {
  postmortem: StoredPostmortem;
  onClose: () => void;
}): JSX.Element {
  const ref = useRef<HTMLDialogElement>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    ref.current?.showModal();
  }, []);

  // Closed through the element, not by unmounting it. A <dialog> restores focus to
  // whatever opened it, but only when the browser runs its close steps — unmounting
  // skips them and leaves a keyboard user on <body>, tabbing from the top of the page.
  const dismiss = (): void => ref.current?.close();

  return (
    <dialog
      ref={ref}
      aria-modal="true"
      aria-label="Post-mortem"
      // Fires for the button and for Escape alike, so the parent unmounts only after
      // the browser has finished closing.
      onClose={onClose}
      className="w-[min(46rem,92vw)] rounded border border-slate-700 bg-slate-900 p-0 text-slate-200 backdrop:bg-black/60"
    >
      <header className="flex items-center gap-3 border-b border-slate-800 px-4 py-2">
        <h2 className="text-sm font-semibold">Post-mortem</h2>
        <span data-testid="generated-by" className="text-xs text-slate-400">
          {provenance(postmortem.generatedBy)}
        </span>
        <span className="ml-auto flex gap-2">
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(toMarkdown(postmortem)).then(() => {
                setCopied(true);
              });
            }}
            className="rounded border border-slate-700 px-2 py-0.5 text-xs hover:bg-slate-800"
          >
            {copied ? 'Copied' : 'Copy as Markdown'}
          </button>
          <button
            type="button"
            onClick={dismiss}
            className="rounded border border-slate-700 px-2 py-0.5 text-xs hover:bg-slate-800"
          >
            Close
          </button>
        </span>
      </header>

      <div className="max-h-[70vh] overflow-y-auto px-4 py-3">
        <p className="mb-4 text-base font-medium text-slate-100">{postmortem.summary}</p>

        <Field heading="Symptoms">{postmortem.symptoms}</Field>
        <Field heading="Root cause">{postmortem.rootCause}</Field>
        <Field heading="Resolution">{postmortem.resolution}</Field>

        {postmortem.timeline.length > 0 && (
          <Field heading="Timeline">
            <ol className="flex flex-col gap-1">
              {postmortem.timeline.map((entry, i) => (
                <li key={i} className="flex gap-2">
                  <span className="shrink-0 font-mono text-xs text-slate-500">{entry.ts}</span>
                  <span>{entry.text}</span>
                </li>
              ))}
            </ol>
          </Field>
        )}

        {postmortem.actionItems.length > 0 && (
          <Field heading="Action items">
            <ul className="list-inside list-disc">
              {postmortem.actionItems.map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          </Field>
        )}

        {postmortem.affectedServices.length > 0 && (
          <Field heading="Affected services">
            <span className="font-mono text-xs">{postmortem.affectedServices.join(', ')}</span>
          </Field>
        )}
      </div>
    </dialog>
  );
}
