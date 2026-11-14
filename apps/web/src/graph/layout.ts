import { forceCenter, forceCollide, forceLink, forceManyBody, forceSimulation, type SimulationNodeDatum } from 'd3-force';
import type { Graph, NodeType } from '../api.js';

export const NODE_COLOURS: Record<NodeType, string> = {
  person: '#60a5fa',
  meeting: '#a78bfa',
  decision: '#34d399',
  action: '#fbbf24',
  document: '#f472b6',
  topic: '#94a3b8',
};

type SimNode = SimulationNodeDatum & { id: string };

/** Seeded by the node's position in the list, so the same graph always lands the same way. */
export function layoutGraph(
  graph: Graph,
  size: { width: number; height: number },
  ticks = 300,
): Map<string, { x: number; y: number }> {
  const n = Math.max(1, graph.nodes.length);
  const nodes: SimNode[] = graph.nodes.map((node, i) => ({
    id: node.id,
    x: size.width / 2 + Math.cos((2 * Math.PI * i) / n) * size.width * 0.3,
    y: size.height / 2 + Math.sin((2 * Math.PI * i) / n) * size.height * 0.3,
  }));
  const ids = new Set(nodes.map((x) => x.id));
  const links = graph.edges
    .filter((e) => ids.has(e.source) && ids.has(e.target))
    .map((e) => ({ source: e.source, target: e.target }));

  const sim = forceSimulation(nodes)
    .force('link', forceLink<SimNode, { source: string; target: string }>(links).id((d) => d.id).distance(70))
    .force('charge', forceManyBody().strength(-160))
    .force('center', forceCenter(size.width / 2, size.height / 2))
    .force('collide', forceCollide(18))
    .stop();
  for (let i = 0; i < ticks; i++) sim.tick();

  const pad = 24;
  const clamp = (v: number, max: number) => Math.min(max - pad, Math.max(pad, v));
  return new Map(nodes.map((d) => [d.id, { x: clamp(d.x ?? 0, size.width), y: clamp(d.y ?? 0, size.height) }]));
}
