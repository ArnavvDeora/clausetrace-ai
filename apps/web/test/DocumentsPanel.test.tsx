import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DocumentsPanel } from '../src/components/DocumentsPanel.js';

const ORG = '3f8a1c2e-0000-4000-8000-0000000000aa';
const doc = { id: 'd1', filename: 'data-policy.md', mime: 'text/markdown', bytes: 2048, pages: null, passages: 3, uploadedAt: '2026-11-14T10:00:00Z', kind: 'other' };

function mockFetch(handler: (url: string, init?: RequestInit) => Response) {
  const fn = vi.fn(async (url: string, init?: RequestInit) => handler(url, init));
  vi.stubGlobal('fetch', fn);
  return fn;
}

beforeEach(() => vi.unstubAllGlobals());

describe('DocumentsPanel', () => {
  it('lists the team’s documents', async () => {
    mockFetch(() => new Response(JSON.stringify([doc]), { status: 200 }));
    render(<DocumentsPanel apiUrl="http://api" orgId={ORG} />);
    expect(await screen.findByText('data-policy.md')).toBeInTheDocument();
    expect(screen.getByText(/3 passages/)).toBeInTheDocument();
    expect(screen.getByText('data-policy.md').closest('div')).toHaveAttribute('id', 'document-d1');
  });

  it('uploads a chosen file as the request body and shows it', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    mockFetch((url, init) => {
      calls.push({ url, init });
      if (init?.method === 'POST') return new Response(JSON.stringify({ document: doc }), { status: 201 });
      return new Response('[]', { status: 200 });
    });
    render(<DocumentsPanel apiUrl="http://api" orgId={ORG} />);
    const file = new File(['# Policy'], 'data-policy.md', { type: 'text/markdown' });
    await userEvent.upload(screen.getByLabelText(/upload a document/i), file);
    expect(await screen.findByText('data-policy.md')).toBeInTheDocument();
    const post = calls.find((c) => c.init?.method === 'POST')!;
    expect(post.url).toBe(`http://api/api/documents?name=data-policy.md&orgId=${ORG}&kind=other`);
    expect(post.init?.body).toBe(file);
  });

  it('says why a file was refused', async () => {
    mockFetch((_url, init) =>
      init?.method === 'POST'
        ? new Response(JSON.stringify({ error: 'no_text', message: 'No text found. Is it a scanned PDF?' }), { status: 422 })
        : new Response('[]', { status: 200 }),
    );
    render(<DocumentsPanel apiUrl="http://api" orgId={ORG} />);
    await userEvent.upload(screen.getByLabelText(/upload a document/i), new File(['x'], 'scan.pdf'));
    expect(await screen.findByRole('alert')).toHaveTextContent('No text found. Is it a scanned PDF?');
  });

  it('refuses a file over 10 MB without sending it', async () => {
    const fetchFn = mockFetch(() => new Response('[]', { status: 200 }));
    render(<DocumentsPanel apiUrl="http://api" orgId={ORG} />);
    const big = new File(['x'], 'huge.pdf');
    Object.defineProperty(big, 'size', { value: 10 * 1024 * 1024 + 1 });
    await userEvent.upload(screen.getByLabelText(/upload a document/i), big);
    expect(await screen.findByRole('alert')).toHaveTextContent('Files can be up to 10 MB.');
    expect(fetchFn.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('forgets a document when asked', async () => {
    let listed = [doc];
    mockFetch((_url, init) => {
      if (init?.method === 'DELETE') {
        listed = [];
        return new Response(null, { status: 204 });
      }
      return new Response(JSON.stringify(listed), { status: 200 });
    });
    render(<DocumentsPanel apiUrl="http://api" orgId={ORG} />);
    await userEvent.click(await screen.findByRole('button', { name: /remove data-policy.md/i }));
    await waitFor(() => expect(screen.queryByText('data-policy.md')).not.toBeInTheDocument());
  });

  it('says so when a document could not be removed, and keeps it listed', async () => {
    mockFetch((_url, init) =>
      init?.method === 'DELETE' ? new Response('nope', { status: 500 }) : new Response(JSON.stringify([doc]), { status: 200 }),
    );
    render(<DocumentsPanel apiUrl="http://api" orgId={ORG} />);
    await userEvent.click(await screen.findByRole('button', { name: /remove data-policy.md/i }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByText('data-policy.md')).toBeInTheDocument();
  });

  it('scrolls to the document the address names', async () => {
    const scrolled = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrolled;
    window.location.hash = '#document-d1';
    try {
      mockFetch(() => new Response(JSON.stringify([doc]), { status: 200 }));
      render(<DocumentsPanel apiUrl="http://api" orgId={ORG} />);
      await screen.findByText('data-policy.md');
      await waitFor(() => expect(scrolled).toHaveBeenCalled());
      expect(scrolled.mock.instances[0]).toHaveAttribute('id', 'document-d1');
    } finally {
      Element.prototype.scrollIntoView = original;
      window.location.hash = '';
    }
  });

  it('uploads with the chosen kind and changes a document’s kind', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    mockFetch((url, init) => {
      calls.push({ url, init });
      if (init?.method === 'POST') return new Response(JSON.stringify({ document: { ...doc, kind: 'design' } }), { status: 201 });
      if (init?.method === 'PATCH') return new Response(JSON.stringify({ document: { ...doc, kind: 'incident' } }), { status: 200 });
      return new Response(JSON.stringify([doc]), { status: 200 });
    });
    render(<DocumentsPanel apiUrl="http://api" orgId={ORG} />);
    await screen.findByText('data-policy.md');
    await userEvent.selectOptions(screen.getByLabelText('Kind for new uploads'), 'design');
    await userEvent.upload(screen.getByLabelText(/upload a document/i), new File(['# x'], 'auth.md'));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('&kind=design'))).toBe(true));

    await userEvent.selectOptions(screen.getByLabelText('Kind of data-policy.md'), 'incident');
    const patch = await waitFor(() => calls.find((c) => c.init?.method === 'PATCH')!);
    expect(patch.url).toBe(`http://api/api/documents/d1?orgId=${ORG}`);
    expect(patch.init?.body).toBe(JSON.stringify({ kind: 'incident' }));
  });

  it('shows an error and keeps the previous kind when the change fails', async () => {
    mockFetch((_url, init) =>
      init?.method === 'PATCH' ? new Response('{}', { status: 500 }) : new Response(JSON.stringify([doc]), { status: 200 }),
    );
    render(<DocumentsPanel apiUrl="http://api" orgId={ORG} />);
    await screen.findByText('data-policy.md');
    await userEvent.selectOptions(screen.getByLabelText('Kind of data-policy.md'), 'incident');
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not change the kind');
    expect(screen.getByLabelText('Kind of data-policy.md')).toHaveValue('other');
  });
});
