import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PostmortemDialog, toMarkdown } from '../src/components/PostmortemDialog.js';
import type { StoredPostmortem } from '../src/api.js';

const doc: StoredPostmortem = {
  summary: 'Checkout failed for eleven minutes',
  symptoms: 'ERR_5011 on every checkout call',
  rootCause: 'The connection pool was exhausted after a deploy raised concurrency',
  resolution: 'Rolled the deploy back and raised the pool ceiling',
  timeline: [{ ts: '2026-08-09T14:32:00.000Z', text: 'first alert' }],
  actionItems: ['Alert on pool saturation'],
  affectedServices: ['payment-svc'],
  generatedBy: 'template_fallback',
  generatedAt: '2026-08-09T14:45:00.000Z',
};

beforeEach(() => {
  // jsdom implements neither. showModal sets `open` in a real browser, and without
  // that the dialog exposes no role and every assertion below tests nothing.
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
    this.setAttribute('open', '');
  });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
    this.removeAttribute('open');
  });
});

describe('PostmortemDialog', () => {
  it('renders every part of the document', () => {
    render(<PostmortemDialog postmortem={doc} onClose={() => undefined} />);

    expect(screen.getByText(doc.summary)).toBeInTheDocument();
    expect(screen.getByText(doc.symptoms)).toBeInTheDocument();
    expect(screen.getByText(doc.rootCause)).toBeInTheDocument();
    expect(screen.getByText(doc.resolution)).toBeInTheDocument();
    expect(screen.getByText(/first alert/)).toBeInTheDocument();
    expect(screen.getByText(/Alert on pool saturation/)).toBeInTheDocument();
    expect(screen.getByText(/payment-svc/)).toBeInTheDocument();
  });

  it('says the document came from the template, not a model', () => {
    // A reader who cannot tell a model's summary from a mechanical one has no way to
    // weigh it. §5.5 argues for the fallback because it is honest about itself.
    render(<PostmortemDialog postmortem={doc} onClose={() => undefined} />);
    expect(screen.getByTestId('generated-by')).toHaveTextContent(/template/i);
  });

  it('says when a model wrote it', () => {
    render(
      <PostmortemDialog postmortem={{ ...doc, generatedBy: 'llm' }} onClose={() => undefined} />,
    );
    expect(screen.getByTestId('generated-by')).toHaveTextContent(/model/i);
  });

  it('is a modal dialog, because a post-mortem is read after the incident', () => {
    render(<PostmortemDialog postmortem={doc} onClose={() => undefined} />);
    expect(screen.getByRole('dialog')).toHaveAttribute('aria-modal', 'true');
  });

  it('closes the dialog element rather than just unmounting it', async () => {
    // A <dialog> restores focus to whatever opened it — but only when the browser
    // runs its close steps. Unmounting the element skips them, and a keyboard user
    // is left on <body>, tabbing from the top of the page.
    const closed = vi.fn();
    HTMLDialogElement.prototype.close = closed;

    render(<PostmortemDialog postmortem={doc} onClose={() => undefined} />);
    await userEvent.click(screen.getByRole('button', { name: /close/i }));

    expect(closed).toHaveBeenCalled();
  });

  it('tells the parent once the dialog has actually closed', () => {
    const onClose = vi.fn();
    render(<PostmortemDialog postmortem={doc} onClose={onClose} />);

    // The native close event, which fires for the button and for Escape alike.
    screen.getByRole('dialog').dispatchEvent(new Event('close'));

    expect(onClose).toHaveBeenCalled();
  });

  it('copies the document as markdown', async () => {
    // Copy rather than download: a viewer's sandbox can block a download, and a war
    // room pastes into Slack anyway.
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });

    render(<PostmortemDialog postmortem={doc} onClose={() => undefined} />);
    await userEvent.click(screen.getByRole('button', { name: /copy/i }));

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(String(writeText.mock.calls[0]?.[0])).toContain(doc.rootCause);
  });

  it('renders an empty timeline and empty action items without breaking', () => {
    render(
      <PostmortemDialog
        postmortem={{ ...doc, timeline: [], actionItems: [], affectedServices: [] }}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByText(doc.summary)).toBeInTheDocument();
  });
});

describe('toMarkdown', () => {
  it('leads with the summary as a heading', () => {
    expect(toMarkdown(doc).startsWith('# ')).toBe(true);
  });

  it('carries every section', () => {
    const md = toMarkdown(doc);
    for (const part of [doc.symptoms, doc.rootCause, doc.resolution, 'first alert']) {
      expect(md).toContain(part);
    }
  });

  it('records how it was generated, so a pasted document stays honest', () => {
    expect(toMarkdown(doc)).toContain('template');
  });

  it('omits a section that has nothing in it', () => {
    const md = toMarkdown({ ...doc, actionItems: [] });
    expect(md).not.toContain('## Action items');
  });
});
