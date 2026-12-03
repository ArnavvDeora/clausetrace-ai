import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DocumentPicker } from '../src/components/DocumentPicker.js';

const ORG = '3f8a1c2e-0000-4000-8000-0000000000aa';
const doc = (id: string, filename: string) => ({ id, filename, mime: 'text/markdown', bytes: 10, pages: null, passages: 1, uploadedAt: '2026-11-14T10:00:00Z', kind: 'other' });

beforeEach(() => vi.unstubAllGlobals());

describe('DocumentPicker', () => {
  it('lists the team’s documents to pick, minus ones already attached', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify([doc('d1', 'auth.md'), doc('d2', 'old.md')]), { status: 200 })));
    const onToggle = vi.fn();
    render(<DocumentPicker apiUrl="http://api" orgId={ORG} selected={[]} onToggle={onToggle} onUploaded={() => {}} exclude={['d2']} />);
    await userEvent.click(await screen.findByLabelText('auth.md'));
    expect(onToggle).toHaveBeenCalledWith('d1');
    expect(screen.queryByLabelText('old.md')).not.toBeInTheDocument();
  });

  it('uploads a new file with its kind and hands it back', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(url);
      return init?.method === 'POST'
        ? new Response(JSON.stringify({ document: doc('d9', 'design.md') }), { status: 201 })
        : new Response('[]', { status: 200 });
    }));
    const onUploaded = vi.fn();
    render(<DocumentPicker apiUrl="http://api" orgId={ORG} selected={[]} onToggle={() => {}} onUploaded={onUploaded} />);
    await userEvent.selectOptions(screen.getByLabelText('Kind for the upload'), 'design');
    await userEvent.upload(screen.getByLabelText(/upload and attach/i), new File(['# d'], 'design.md'));
    await waitFor(() => expect(onUploaded).toHaveBeenCalledWith(expect.objectContaining({ id: 'd9' })));
    expect(calls.some((u) => u.endsWith('&kind=design'))).toBe(true);
  });
});
