import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useSession } from '../src/session.js';
import { MeetingDocuments } from '../src/components/MeetingDocuments.js';

const attached = { id: 'd1', filename: 'auth.md', kind: 'design', summary: 'Tokens last 15 minutes.', excerpt: null, uploadedAt: '2026-11-14T10:00:00Z', attachedAt: '2026-12-03T09:00:00Z', attachedBy: null };
const teamDoc = { id: 'd2', filename: 'runbook.md', mime: 'text/markdown', bytes: 10, pages: null, passages: 1, uploadedAt: '2026-11-14T10:00:00Z', kind: 'runbook' };

afterEach(() => {
  vi.unstubAllGlobals();
  useSession.setState({ status: 'open', role: null });
});

describe('MeetingDocuments', () => {
  it('shows attached documents with their kind and summary, and attaches another', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith('/api/meetings/m1/documents') && init?.method === 'POST') {
        return new Response(JSON.stringify({ documents: [attached, { ...teamDoc, summary: null, excerpt: null, attachedAt: '', attachedBy: null }] }), { status: 201 });
      }
      if (url.endsWith('/api/meetings/m1/documents')) return new Response(JSON.stringify([attached]), { status: 200 });
      return new Response(JSON.stringify([teamDoc]), { status: 200 });
    }));
    render(<MeetingDocuments apiUrl="http://api" orgId="o1" meetingId="m1" />);
    expect(await screen.findByText('auth.md')).toBeInTheDocument();
    expect(screen.getByText('Design doc')).toBeInTheDocument();
    expect(screen.getByText('Tokens last 15 minutes.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /attach a document/i }));
    await userEvent.click(await screen.findByLabelText('runbook.md'));
    await waitFor(() => expect(screen.getByText('runbook.md', { selector: 'span' })).toBeInTheDocument());
    expect(calls.find((c) => c.init?.method === 'POST')!.init?.body).toBe(JSON.stringify({ documentId: 'd2' }));
  });

  it('disables attaching and detaching for a Viewer, with the reason', async () => {
    useSession.setState({ status: 'user', role: 'viewer' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify([attached]), { status: 200 })));
    render(<MeetingDocuments apiUrl="http://api" orgId="o1" meetingId="m1" />);
    await screen.findByText('auth.md');
    const attach = screen.getByRole('button', { name: /attach a document/i });
    expect(attach).toBeDisabled();
    expect(attach).toHaveAttribute('title', "Your role (Viewer) can't do this. Ask an Admin.");
    expect(screen.getByRole('button', { name: /detach auth.md/i })).toBeDisabled();
  });

  it('says so when the list cannot be loaded, instead of showing none attached', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
    render(<MeetingDocuments apiUrl="http://api" orgId="o1" meetingId="m1" />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not load/i);
    expect(screen.queryByText('None attached.')).not.toBeInTheDocument();
  });

  it('shows the reason when attaching fails, such as the cap being reached', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return new Response(JSON.stringify({ error: 'too_many_documents', message: 'At most 10 documents per meeting.' }), { status: 409 });
      if (url.endsWith('/api/meetings/m1/documents')) return new Response(JSON.stringify([attached]), { status: 200 });
      return new Response(JSON.stringify([teamDoc]), { status: 200 });
    }));
    render(<MeetingDocuments apiUrl="http://api" orgId="o1" meetingId="m1" />);
    await screen.findByText('auth.md');
    await userEvent.click(screen.getByRole('button', { name: /attach a document/i }));
    await userEvent.click(await screen.findByLabelText('runbook.md'));
    expect(await screen.findByRole('alert')).toHaveTextContent('At most 10 documents per meeting.');
  });

  it('detaches a document, and keeps it listed with an error when that fails', async () => {
    let fail = false;
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'DELETE') return fail ? new Response('{}', { status: 500 }) : new Response(null, { status: 204 });
      return new Response(JSON.stringify([attached]), { status: 200 });
    }));
    render(<MeetingDocuments apiUrl="http://api" orgId="o1" meetingId="m1" />);
    await screen.findByText('auth.md');
    fail = true;
    await userEvent.click(screen.getByRole('button', { name: /detach auth.md/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not detach/i);
    expect(screen.getByText('auth.md')).toBeInTheDocument();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: /detach auth.md/i }));
    await waitFor(() => expect(screen.queryByText('auth.md')).not.toBeInTheDocument());
  });

  it('shows the server’s reason when detaching is refused', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'DELETE') {
        return new Response(JSON.stringify({ error: 'forbidden', reason: 'This needs the Member role or higher.' }), { status: 403 });
      }
      return new Response(JSON.stringify([attached]), { status: 200 });
    }));
    render(<MeetingDocuments apiUrl="http://api" orgId="o1" meetingId="m1" />);
    await screen.findByText('auth.md');
    await userEvent.click(screen.getByRole('button', { name: /detach auth.md/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This needs the Member role or higher.');
  });
});
