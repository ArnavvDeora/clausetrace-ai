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
  const byId = useMemo(() => new Map((graph?.nodes ?? []).map((n) => [n.id, n])), [graph]);
  const q = query.trim().toLowerCase();

  if (failed) return <p className="p-6 text-fg-mid">The graph could not be loaded.</p>;
  if (visible === null) return <p className="p-6 text-fg-faint">Drawing your team’s memory…</p>;

  const node = selected ? byId.get(selected) : undefined;
  return (
    <main className="flex min-h-screen flex-col bg-ink text-fg">
      <header className="flex flex-wrap items-center gap-4 border-b border-edge px-6 py-3">
        <a href="/" className="font-mono text-[11px] font-semibold uppercase tracking-badge text-fg-faint">
          ← ClauseTrace
        </a>
        <h1 className="text-[16px] font-semibold text-fg-bright">Team memory</h1>
        <input
          type="search"
          aria-label="Search the graph"
          placeholder="Search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="rounded border border-edge bg-ink-sunken px-2 py-1 text-[13px]"
        />
        {TYPES.map((t) => (
          <label key={t.type} className="flex items-center gap-1.5 text-[12px] text-fg-mid">
            <input
              type="checkbox"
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
      </header>
      <div className="flex flex-1">
        {visible.nodes.length === 0 ? (
          <p className="p-6 text-fg-faint">Nothing yet. Hold a meeting or upload a document, and it appears here.</p>
        ) : (
          <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className="h-[calc(100vh-56px)] flex-1" role="img" aria-label="Knowledge graph">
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
                  stroke={e.type === 'contradicts' ? '#f87171' : e.type === 'updates' ? '#fbbf24' : '#334155'}
                  strokeWidth={CONFLICT.has(e.type) ? 2.5 : 1}
                  strokeDasharray={e.type === 'mentions' ? '3 3' : undefined}
                />
              );
            })}
            {visible.nodes.map((n) => {
              const p = positions.get(n.id);
              if (!p) return null;
              const match = q === '' || n.label.toLowerCase().includes(q);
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
                  <circle r={n.type === 'meeting' || n.type === 'document' ? 9 : 6} fill={NODE_COLOURS[n.type]} stroke={selected === n.id ? '#fff' : 'none'} strokeWidth={2} />
                  <text x={11} y={4} fontSize={10} fill="#cbd5e1">
                    {n.label.length > 32 ? `${n.label.slice(0, 31)}…` : n.label}
                  </text>
                </g>
              );
            })}
          </svg>
        )}
        {node && <NodePanel node={node} edges={graph?.edges ?? []} nodes={byId} onClose={() => setSelected(null)} />}
      </div>
    </main>
  );
}
