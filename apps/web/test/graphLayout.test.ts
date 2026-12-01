import { describe, it, expect } from 'vitest';
import { layoutGraph } from '../src/graph/layout.js';
import type { Graph } from '../src/api.js';

const graph: Graph = {
  nodes: [
    { id: 'meeting:m1', type: 'meeting', label: 'Planning', evidence: [] },
    { id: 'decision:d1', type: 'decision', label: 'Keep logs 90 days', evidence: [] },
    { id: 'person:priya', type: 'person', label: 'Priya', evidence: [] },
  ],
  edges: [
    { source: 'decision:d1', target: 'meeting:m1', type: 'decided_in' },
    { source: 'person:priya', target: 'meeting:m1', type: 'spoke_in' },
  ],
  truncated: false,
};

describe('layoutGraph', () => {
  it('places every node inside the box', () => {
    const pos = layoutGraph(graph, { width: 800, height: 600 });
    expect(pos.size).toBe(3);
    for (const p of pos.values()) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(800);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(600);
    }
  });

  it('is the same every time for the same graph', () => {
    const a = layoutGraph(graph, { width: 800, height: 600 });
    const b = layoutGraph(graph, { width: 800, height: 600 });
    expect([...a.entries()]).toEqual([...b.entries()]);
  });
});

describe('layout helpers', () => {
  it('truncates to 24 characters with an ellipsis', async () => {
    const { truncateLabel } = await import('../src/graph/layout.js');
    expect(truncateLabel('short')).toBe('short');
    expect(truncateLabel('x'.repeat(40))).toHaveLength(24);
    expect(truncateLabel('x'.repeat(40)).endsWith('…')).toBe(true);
  });

  it('draws busier nodes larger', async () => {
    const { nodeRadius } = await import('../src/graph/layout.js');
    expect(nodeRadius('decision', 6)).toBeGreaterThan(nodeRadius('decision', 1));
  });

  it('keeps neighbours apart', () => {
    const g: Graph = {
      nodes: Array.from({ length: 6 }, (_, i) => ({ id: `n${i}`, type: 'decision' as const, label: 'A fairly long decision label', evidence: [] })),
      edges: [],
      truncated: false,
    };
    const pos = [...layoutGraph(g, { width: 960, height: 640 }).values()];
    for (let i = 0; i < pos.length; i++)
      for (let j = i + 1; j < pos.length; j++)
        expect(Math.hypot(pos[i]!.x - pos[j]!.x, pos[i]!.y - pos[j]!.y)).toBeGreaterThan(40);
  });
});

describe('layout at scale', () => {
  it('lays out 200 nodes quickly, without piling them on the border', () => {
    const nodes = Array.from({ length: 200 }, (_, i) => ({
      id: `n${i}`,
      type: (['meeting', 'decision', 'action', 'person', 'document', 'topic'] as const)[i % 6]!,
      label: `Node number ${i} with a reasonably long label`,
      evidence: [],
    }));
    const edges = nodes.slice(1).map((n, i) => ({ source: n.id, target: `n${Math.floor(i / 3)}`, type: 'mentions' as const }));
    const g: Graph = { nodes, edges, truncated: false };
    const started = performance.now();
    const pos = layoutGraph(g, { width: 960, height: 640 });
    const ms = performance.now() - started;
    expect(pos.size).toBe(200);
    expect(ms).toBeLessThan(2000); // about 300 ms locally; generous for CI
    const grow = Math.sqrt(200 / 15);
    const [w, h] = [960 * grow, 640 * grow];
    const onBorder = [...pos.values()].filter((p) => p.x <= 25 || p.y <= 25 || p.x >= w - 25 || p.y >= h - 25);
    expect(onBorder.length).toBeLessThan(20);
  });
});
