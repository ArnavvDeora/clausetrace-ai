import { useEffect, useMemo, useState, type JSX } from 'react';
import { fetchGraph, type Graph, type NodeType } from '../api.js';
import { layoutGraph, NODE_COLOURS } from './layout.js';
import { NodePanel } from './NodePanel.js';

const WIDTH = 960;
const HEIGHT = 640;
const TYPES: Array<{ type: NodeType; label: string }> = [
  { type: 'meeting', label: 'Meetings' },
  { type: 'decision', label: 'Decisions' },
  { type: 'action', label: 'Action items' },
  { type: 'person', label: 'People' },
  { type: 'document', label: 'Documents' },
  { type: 'topic', label: 'Topics' },
];
const CONFLICT = new Set(['contradicts', 'updates']);

/** The team's memory as one picture: who decided what, where, and what it conflicts with. */
export function GraphView({ apiUrl, orgId }: { apiUrl: string; orgId: string }): JSX.Element {
  const [graph, setGraph] = useState<Graph | null>(null);
  const [failed, setFailed] = useState(false);
  const [hidden, setHidden] = useState<Set<NodeType>>(new Set());
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchGraph(apiUrl, orgId)
      .then((g) => {
        if (!cancelled) setGraph(g);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [apiUrl, orgId]);

  const visible = useMemo<Graph | null>(() => {
    if (graph === null) return null;
    const nodes = graph.nodes.filter((n) => !hidden.has(n.type));
    const ids = new Set(nodes.map((n) => n.id));
    return { ...graph, nodes, edges: graph.edges.filter((e) => ids.has(e.source) && ids.has(e.target)) };
  }, [graph, hidden]);
  const positions = useMemo(() => (visible ? layoutGraph(visible, { width: WIDTH, height: HEIGHT }) : new Map()), [visible]);
  // Fitted to the drawing, so a young team's handful of nodes fills the card instead
  // of floating in the middle of it. Never tighter than a minimum, so two nodes do not
  // become two giant dots; room on the right for labels.
  const viewBox = useMemo(() => {
    const points = [...positions.values()] as Array<{ x: number; y: number }>;
    if (points.length === 0) return `0 0 ${WIDTH} ${HEIGHT}`;
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const w = Math.max(maxX - minX + 220, 420);
    const h = Math.max(maxY - minY + 80, 280);
    const cx = (minX + maxX) / 2 + 70;
    const cy = (minY + maxY) / 2;
    return `${cx - w / 2} ${cy - h / 2} ${w} ${h}`;
  }, [positions]);
  const byId = useMemo(() => new Map((graph?.nodes ?? []).map((n) => [n.id, n])), [graph]);
  const q = query.trim().toLowerCase();

  if (failed) return <p className="p-6 text-fg-mid">The graph could not be loaded.</p>;
  if (visible === null) return <p className="p-6 text-fg-faint">Drawing your team’s memory…</p>;

  const node = selected ? byId.get(selected) : undefined;
  return (
    <div className="flex h-full min-h-0 flex-col gap-4 p-4 md:p-6">
      <header className="flex flex-col gap-3">
        <div>
          <h1 className="text-xl font-semibold text-fg-bright">Team knowledge graph</h1>
          <p className="mt-0.5 text-xs text-fg-mid">
            Meetings, decisions, people, topics and documents, with conflicts drawn in red. Choose a node to see
            what it rests on.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="search"
            aria-label="Search the graph"
            placeholder="Search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="rounded-full border border-edge bg-ink-panel px-3 py-1.5 text-[13px] text-fg placeholder:text-fg-faint focus:border-signal-info focus:outline-none"
          />
          {TYPES.map((t) => (
            <label
              key={t.type}
              className="flex cursor-pointer items-center gap-1.5 rounded-full border border-edge bg-ink-panel px-2.5 py-1 text-[12px] text-fg-mid has-[:checked]:text-fg"
            >
              <input
                type="checkbox"
                className="accent-signal-info"
                checked={!hidden.has(t.type)}
                onChange={() =>
                  setHidden((h) => {
                    const next = new Set(h);
                    if (next.has(t.type)) next.delete(t.type);
                    else next.add(t.type);
                    return next;
                  })
                }
              />
              <span aria-hidden="true" style={{ color: NODE_COLOURS[t.type] }}>●</span>
              {t.label}
            </label>
          ))}
          {graph?.truncated && <span className="text-[12px] text-signal-warn">Showing the most recent 300 items.</span>}
        </div>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="min-h-[24rem] overflow-hidden rounded-2xl border border-edge bg-ink-panel shadow-sm lg:col-span-8 lg:min-h-0">
          {visible.nodes.length === 0 ? (
            <p className="p-6 text-fg-faint">Nothing yet. Hold a meeting or upload a document, and it appears here.</p>
          ) : (
            <svg viewBox={viewBox} className="size-full" role="img" aria-label="Knowledge graph">
              {visible.edges.map((e) => {
                const a = positions.get(e.source);
                const b = positions.get(e.target);
                if (!a || !b) return null;
                return (
                  <line
                    key={`${e.source}-${e.target}-${e.type}`}
                    x1={a.x}
                    y1={a.y}
                    x2={b.x}
                    y2={b.y}
                    stroke={
                      e.type === 'contradicts' ? '#f43f5e' : e.type === 'updates' ? '#f59e0b' : 'rgb(var(--c-edge-btn))'
                    }
                    strokeWidth={CONFLICT.has(e.type) ? 2.5 : 1}
                    strokeDasharray={e.type === 'mentions' ? '3 3' : CONFLICT.has(e.type) ? '6 4' : undefined}
                  />
                );
              })}
              {visible.nodes.map((n) => {
                const p = positions.get(n.id);
                if (!p) return null;
                const match = q === '' || n.label.toLowerCase().includes(q);
                const big = n.type === 'meeting' || n.type === 'document';
                return (
                  <g
                    key={n.id}
                    role="button"
                    tabIndex={0}
                    aria-label={`${n.type}: ${n.label}`}
                    data-match={String(q !== '' && match)}
                    opacity={match ? 1 : 0.25}
                    transform={`translate(${p.x},${p.y})`}
                    onClick={() => setSelected(n.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') setSelected(n.id);
                    }}
                    className="cursor-pointer"
                  >
                    <circle
                      r={(big ? 9 : 6) + (selected === n.id ? 3 : 0)}
                      fill={NODE_COLOURS[n.type]}
                      stroke={selected === n.id ? 'rgb(var(--c-fg-bright))' : 'none'}
                      strokeWidth={2}
                    />
                    <text x={big ? 13 : 10} y={4} fontSize={10} fontWeight={big ? 600 : 400} fill="rgb(var(--c-fg-mid))">
                      {n.label.length > 32 ? `${n.label.slice(0, 31)}…` : n.label}
                    </text>
                  </g>
                );
              })}
            </svg>
          )}
        </div>
        <div className="flex min-h-0 flex-col gap-3 rounded-2xl border border-edge bg-ink-panel p-4 shadow-sm lg:col-span-4">
          {node ? (
            <NodePanel node={node} edges={graph?.edges ?? []} nodes={byId} onClose={() => setSelected(null)} />
          ) : (
            <>
              <h2 className="text-sm font-semibold text-fg-bright">Node evidence</h2>
              <p className="text-xs text-fg-mid">
                Choose any node to see the meeting it came from, the words a decision was made in, or the document
                passage.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
