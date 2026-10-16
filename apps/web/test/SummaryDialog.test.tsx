import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SummaryDialog } from '../src/components/SummaryDialog.js';

beforeEach(() => {
  // jsdom implements neither; see PostmortemDialog.test.tsx.
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
    this.setAttribute('open', '');
  });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
    this.removeAttribute('open');
  });
});

describe('SummaryDialog', () => {
  it('shows the summary, the notes it came from, and who wrote it', () => {
    render(
      <SummaryDialog
        summary={{
          playbook: 'planning',
          summary: 'The team chose Postgres for auth.',
          notes: { decisions: [{ text: 'Use Postgres for auth', segmentIds: ['s1'] }] },
          generatedBy: 'llm',
          generatedAt: '2026-10-16T10:00:00.000Z',
        }}
        onClose={() => {}}
      />,
    );
    expect(screen.getByRole('dialog', { name: 'Meeting summary' })).toBeInTheDocument();
    expect(screen.getByText('The team chose Postgres for auth.')).toBeInTheDocument();
    expect(screen.getByText('Use Postgres for auth')).toBeInTheDocument();
    expect(screen.getByText('Written by a model from the transcript')).toBeInTheDocument();
  });
});
