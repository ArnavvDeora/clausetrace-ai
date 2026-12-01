import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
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

describe('GraphView interaction (CT-12)', () => {
  it('has zoom, fit and reset controls and a legend with shapes and text', async () => {
    render(<GraphView apiUrl="http://api" orgId={ORG} />);
    await screen.findByRole('button', { name: /decision: keep logs/i });
    for (const name of [/zoom in/i, /zoom out/i, /^fit/i, /^reset/i]) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument();
    }
    const legend = screen.getByRole('list', { name: /legend/i });
    expect(legend).toHaveTextContent('Meetings');
    expect(legend).toHaveTextContent('Contradicts');
    expect(legend.querySelectorAll('svg').length).toBeGreaterThanOrEqual(6);
  });

  it('labels meetings always, other nodes only when focused or zoomed', async () => {
    render(<GraphView apiUrl="http://api" orgId={ORG} />);
    const decision = await screen.findByRole('button', { name: /decision: keep logs/i });
    expect(decision.querySelector('text')).toBeNull();
    expect(screen.getByRole('button', { name: /meeting: retention planning/i }).querySelector('text')).not.toBeNull();
    fireEvent.mouseEnter(decision);
    expect(decision.querySelector('text')).not.toBeNull();
  });

  it('truncates long labels at about 24 characters and keeps the full text as a tooltip', async () => {
    const long = 'A very long decision about log retention windows';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            nodes: [{ id: 'meeting:m1', type: 'meeting', label: long, evidence: [] }],
            edges: [],
            truncated: false,
          }),
          { status: 200 },
        ),
      ),
    );
    render(<GraphView apiUrl="http://api" orgId={ORG} />);
    const node = await screen.findByRole('button', { name: /meeting: a very long/i });
    expect(node.querySelector('text')?.textContent).toHaveLength(24);
    expect(node.querySelector('title')?.textContent).toBe(long);
  });

  it('selecting a node dims everything more than one hop away', async () => {
    const wide = {
      nodes: [
        { id: 'meeting:m1', type: 'meeting', label: 'M1', evidence: [] },
        { id: 'decision:d1', type: 'decision', label: 'D1', evidence: [] },
        { id: 'meeting:m2', type: 'meeting', label: 'M2', evidence: [] },
        { id: 'decision:d2', type: 'decision', label: 'D2', evidence: [] },
      ],
      edges: [
        { source: 'decision:d1', target: 'meeting:m1', type: 'decided_in' },
        { source: 'decision:d2', target: 'meeting:m2', type: 'decided_in' },
      ],
      truncated: false,
    };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(wide), { status: 200 })));
    render(<GraphView apiUrl="http://api" orgId={ORG} />);
    fireEvent.click(await screen.findByRole('button', { name: /decision: d1/i }));
    expect(screen.getByRole('button', { name: /meeting: m1/i })).toHaveAttribute('opacity', '1');
    expect(screen.getByRole('button', { name: /decision: d2/i })).toHaveAttribute('opacity', '0.2');
  });

  it('a dragged node stays pinned and double-click releases it', async () => {
    render(<GraphView apiUrl="http://api" orgId={ORG} />);
    const node = await screen.findByRole('button', { name: /decision: keep logs/i });
    expect(node).toHaveAttribute('data-pinned', 'false');
    // Arrow keys are the keyboard's drag: they pin too.
    fireEvent.keyDown(node, { key: 'ArrowRight' });
    expect(screen.getByRole('button', { name: /decision: keep logs/i })).toHaveAttribute('data-pinned', 'true');
    fireEvent.doubleClick(screen.getByRole('button', { name: /decision: keep logs/i }));
    expect(screen.getByRole('button', { name: /decision: keep logs/i })).toHaveAttribute('data-pinned', 'false');
  });
});

describe('GraphView accessibility', () => {
  it('is a labelled group, so the node buttons inside stay reachable', async () => {
    render(<GraphView apiUrl="http://api" orgId={ORG} />);
    const g = await screen.findByRole('group', { name: 'Knowledge graph' });
    expect(g.querySelectorAll('[role="button"]').length).toBeGreaterThan(0);
    expect(screen.queryByRole('img', { name: 'Knowledge graph' })).toBeNull();
  });
});
