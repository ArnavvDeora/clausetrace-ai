import { useEffect, useRef, useState, type JSX, type ReactNode } from 'react';
import type { StoredPostmortem } from '../api.js';

/** 'llm' is an implementation detail; a reader wants to know who wrote it. */
export function provenance(generatedBy: string): string {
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

function Field({ heading, children }: { heading: string; children: ReactNode }): JSX.Element {
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="font-mono text-[9.5px] font-semibold uppercase tracking-badge text-fg-faint">
        {heading}
      </h3>
      {children}
    </section>
  );
}

function Prose({ children }: { children: string }): JSX.Element {
  return <p className="text-[15px] leading-relaxed text-fg-body">{children}</p>;
}

/**
 * A modal, deliberately: a post-mortem is read after the meeting rather than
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
      className="w-[min(62rem,94vw)] rounded-lg border border-edge-strong bg-ink-panel p-0 text-fg backdrop:bg-black/70"
    >
      <header className="flex flex-wrap items-start gap-4 border-b border-edge px-7 py-5">
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <span className="font-mono text-[10px] font-semibold uppercase tracking-badge text-fg-faint">
            Post-mortem
          </span>
          <h2 className="text-[25px] font-semibold leading-snug text-fg-bright">
            {postmortem.summary}
          </h2>
          <div className="flex flex-wrap items-center gap-2.5">
            <span
              data-testid="generated-by"
              className="rounded-sm border border-signal-info/45 px-2 py-1 font-mono text-[9.5px] font-semibold uppercase tracking-label text-signal-info"
            >
              {provenance(postmortem.generatedBy)}
            </span>
            <span className="font-mono text-[11.5px] text-fg-faint">
              generated {postmortem.generatedAt}
            </span>
          </div>
        </div>

        <div className="flex flex-none gap-2">
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(toMarkdown(postmortem)).then(() => {
                setCopied(true);
              });
            }}
            className="rounded bg-signal-ok px-3.5 py-3 text-[12.5px] font-semibold text-ink hover:bg-signal-ok/85"
          >
            {copied ? 'Copied' : 'Copy as Markdown'}
          </button>
          <button
            type="button"
            onClick={dismiss}
            className="rounded border border-edge-btn px-3.5 py-3 text-[12.5px] font-medium text-fg-mid hover:bg-ink-chip"
          >
            Close · Esc
          </button>
        </div>
      </header>

      <div className="grid max-h-[70vh] grid-cols-1 overflow-y-auto lg:grid-cols-[1.4fr_1fr]">
        <div className="flex flex-col gap-6 border-edge px-7 py-6 lg:border-r">
          <Field heading="Symptoms">
            <Prose>{postmortem.symptoms}</Prose>
          </Field>
          <Field heading="Root cause">
            <Prose>{postmortem.rootCause}</Prose>
          </Field>
          <Field heading="Resolution">
            <Prose>{postmortem.resolution}</Prose>
          </Field>

          {postmortem.timeline.length > 0 && (
            <Field heading="Timeline">
              <ol className="flex flex-col">
                {postmortem.timeline.map((entry, i) => (
                  <li
                    key={i}
                    className="grid grid-cols-[4rem_1fr] gap-3.5 border-b border-edge-soft py-2"
                  >
                    <span className="font-mono text-[12.5px] tabular-nums text-fg-dim">
                      {entry.ts}
                    </span>
                    <span className="text-sm text-fg-mid">{entry.text}</span>
                  </li>
                ))}
              </ol>
            </Field>
          )}
        </div>

        <div className="flex flex-col gap-6 px-7 py-6">
          {postmortem.actionItems.length > 0 && (
            <Field heading="Action items">
              <ul className="flex flex-col gap-2">
                {postmortem.actionItems.map((item, i) => (
                  <li key={i} className="grid grid-cols-[auto_1fr] items-start gap-2.5">
                    <span
                      aria-hidden="true"
                      className="mt-[7px] size-1.5 flex-none rounded-[1px] bg-signal-info"
                    />
                    <span className="text-sm leading-relaxed text-fg-mid">{item}</span>
                  </li>
                ))}
              </ul>
            </Field>
          )}

          {postmortem.affectedServices.length > 0 && (
            <Field heading="Affected services">
              <div className="flex flex-wrap gap-1.5">
                {postmortem.affectedServices.map((service) => (
                  <span
                    key={service}
                    className="rounded-sm border border-edge-chip bg-ink-chip px-2 py-1.5 font-mono text-xs text-ent-svc underline decoration-ent-svc/60 decoration-wavy underline-offset-[3px]"
                  >
                    {service}
                  </span>
                ))}
              </div>
            </Field>
          )}
        </div>
      </div>
    </dialog>
  );
}
