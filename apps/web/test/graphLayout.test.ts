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
