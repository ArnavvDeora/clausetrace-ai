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

export const LABEL_MAX = 24;

/** About 24 characters, with the whole text left to a tooltip. */
export function truncateLabel(label: string, max = LABEL_MAX): string {
  return label.length > max ? `${label.slice(0, max - 1)}…` : label;
}

/** How many edges touch each node: the busier a node, the bigger it is drawn. */
export function degrees(graph: Graph): Map<string, number> {
  const d = new Map<string, number>(graph.nodes.map((n) => [n.id, 0]));
  for (const e of graph.edges) {
    if (d.has(e.source) && d.has(e.target)) {
      d.set(e.source, (d.get(e.source) ?? 0) + 1);
      d.set(e.target, (d.get(e.target) ?? 0) + 1);
    }
  }
  return d;
}

/** Radius by degree; meetings and documents start larger because they anchor the rest. */
export function nodeRadius(type: NodeType, degree: number): number {
  const base = type === 'meeting' || type === 'document' ? 9 : 6;
  return Math.min(18, base + Math.sqrt(degree) * 1.8);
}

type SimNode = SimulationNodeDatum & { id: string; r: number };

/** Seeded by the node's position in the list, so the same graph always lands the same way. */
export function layoutGraph(
  graph: Graph,
  size: { width: number; height: number },
  maxTicks = 300,
): Map<string, { x: number; y: number }> {
  const n = Math.max(1, graph.nodes.length);
  // The drawing grows with the number of nodes instead of cramming them into one box;
  // the view fits whatever comes out to the screen, so the size is only about spacing.
  const grow = Math.max(1, Math.sqrt(n / 15));
  const width = size.width * grow;
  const height = size.height * grow;
  const deg = degrees(graph);
  const nodes: SimNode[] = graph.nodes.map((node, i) => ({
    id: node.id,
    r: nodeRadius(node.type, deg.get(node.id) ?? 0),
    x: width / 2 + Math.cos((2 * Math.PI * i) / n) * width * 0.3,
    y: height / 2 + Math.sin((2 * Math.PI * i) / n) * height * 0.3,
  }));
  const ids = new Set(nodes.map((x) => x.id));
  const links = graph.edges
    .filter((e) => ids.has(e.source) && ids.has(e.target))
    .map((e) => ({ source: e.source, target: e.target }));

  const sim = forceSimulation(nodes)
    .force('link', forceLink<SimNode, { source: string; target: string }>(links).id((d) => d.id).distance(80))
    .force('charge', forceManyBody().strength(-160).distanceMax(400))
    .force('center', forceCenter(width / 2, height / 2))
    // The dot and a little air; labels are drawn only for a few nodes, so they do not push.
    .force('collide', forceCollide<SimNode>((d) => d.r + 6).strength(0.9))
    .stop();
  // A big graph settles well enough in fewer ticks, and a long synchronous loop freezes the page.
  const ticks = Math.min(maxTicks, n > 100 ? 120 : n > 40 ? 200 : maxTicks);
  for (let i = 0; i < ticks; i++) sim.tick();

  const pad = 24;
  const clamp = (v: number, max: number) => Math.min(max - pad, Math.max(pad, v));
  return new Map(nodes.map((d) => [d.id, { x: clamp(d.x ?? 0, width), y: clamp(d.y ?? 0, height) }]));
}
