import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GraphView } from '../src/graph/GraphView.js';

const ORG = '3f8a1c2e-0000-4000-8000-0000000000aa';
const graph = {
  nodes: [
    { id: 'meeting:m1', type: 'meeting', label: 'Retention planning', meetingId: 'm1', evidence: [{ label: 'Summary', text: 'Agreed log retention.' }] },
    { id: 'decision:d1', type: 'decision', label: 'Keep logs for 90 days', meetingId: 'm1', evidence: [{ label: 'Priya', text: "Let's keep them 90 days." }] },
    { id: 'document:doc1', type: 'document', label: 'data-policy.md', documentId: 'doc1', evidence: [{ label: 'Retention', text: 'Logs are retained for 90 days.' }] },
  ],
  edges: [
    { source: 'decision:d1', target: 'meeting:m1', type: 'decided_in' },
    { source: 'decision:d1', target: 'document:doc1', type: 'updates', reason: 'Same period, restated.' },
  ],
  truncated: false,
};

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(graph), { status: 200 })));
});

describe('GraphView', () => {
  it('draws a node for everything in the team’s memory', async () => {
    render(<GraphView apiUrl="http://api" orgId={ORG} />);
    expect(await screen.findByRole('button', { name: /decision: keep logs for 90 days/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /document: data-policy.md/i })).toBeInTheDocument();
  });

  it('opens a node’s evidence and its links when clicked', async () => {
    render(<GraphView apiUrl="http://api" orgId={ORG} />);
    await userEvent.click(await screen.findByRole('button', { name: /decision: keep logs for 90 days/i }));
    const panel = screen.getByRole('complementary', { name: /keep logs for 90 days/i });
    expect(panel).toHaveTextContent("Let's keep them 90 days.");
    expect(panel).toHaveTextContent('Updates data-policy.md');
    expect(panel).toHaveTextContent('Same period, restated.');
    expect(screen.getByRole('link', { name: /open the meeting/i })).toHaveAttribute('href', '/?meeting=m1');
  });

  it('links a document node to the documents list', async () => {
    render(<GraphView apiUrl="http://api" orgId={ORG} />);
    await userEvent.click(await screen.findByRole('button', { name: /document: data-policy.md/i }));
    expect(screen.getByRole('link', { name: /show in your documents/i })).toHaveAttribute('href', '/?view=documents#document-doc1');
  });

  it('hides a type when its toggle is turned off', async () => {
    render(<GraphView apiUrl="http://api" orgId={ORG} />);
    await screen.findByRole('button', { name: /document: data-policy.md/i });
    await userEvent.click(screen.getByRole('checkbox', { name: /documents/i }));
    expect(screen.queryByRole('button', { name: /document: data-policy.md/i })).not.toBeInTheDocument();
  });

  it('finds a node by search', async () => {
    render(<GraphView apiUrl="http://api" orgId={ORG} />);
    await screen.findByRole('button', { name: /decision: keep logs/i });
    await userEvent.type(screen.getByRole('searchbox', { name: /search the graph/i }), 'policy');
    expect(screen.getByRole('button', { name: /document: data-policy.md/i })).toHaveAttribute('data-match', 'true');
    expect(screen.getByRole('button', { name: /decision: keep logs/i })).toHaveAttribute('data-match', 'false');
  });
});
