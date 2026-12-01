import { memo, useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react';
import { select } from 'd3-selection';
import { zoom as d3Zoom, zoomIdentity, type ZoomBehavior, type ZoomTransform } from 'd3-zoom';
import { drag as d3Drag } from 'd3-drag';
import { Maximize, Minus, Plus, RotateCcw } from 'lucide-react';
import { fetchGraph, type Graph, type GraphEdge, type GraphNode, type NodeType } from '../api.js';
import { degrees, layoutGraph, nodeRadius, NODE_COLOURS, truncateLabel } from './layout.js';
import { NodePanel } from './NodePanel.js';

const WIDTH = 960;
const HEIGHT = 640;
/** Labels of ordinary nodes appear once the picture is zoomed in this far. */
const LABEL_ZOOM = 1.6;
const TYPES: Array<{ type: NodeType; label: string }> = [
  { type: 'meeting', label: 'Meetings' },
  { type: 'decision', label: 'Decisions' },
  { type: 'action', label: 'Action items' },
  { type: 'person', label: 'People' },
  { type: 'document', label: 'Documents' },
  { type: 'topic', label: 'Topics' },
];
const CONFLICT = new Set(['contradicts', 'updates']);

type Point = { x: number; y: number };

/** A distinct outline per type, so the graph and its legend never rely on colour alone. */
export function shapePath(type: NodeType, r: number): string {
  switch (type) {
    case 'meeting': {
      const pts = Array.from({ length: 6 }, (_, i) => {
        const a = (Math.PI / 3) * i - Math.PI / 6;
        return `${(Math.cos(a) * r * 1.1).toFixed(2)},${(Math.sin(a) * r * 1.1).toFixed(2)}`;
      });
      return `M${pts.join('L')}Z`;
    }
    case 'decision':
      return `M0,${-r * 1.3}L${r * 1.3},0L0,${r * 1.3}L${-r * 1.3},0Z`;
    case 'action':
      return `M${-r},${-r}H${r}V${r}H${-r}Z`;
    case 'document':
      return `M0,${-r * 1.2}L${r * 1.15},${r * 0.9}L${-r * 1.15},${r * 0.9}Z`;
    case 'topic':
      return `M${-r},0a${r},${r} 0 1,0 ${2 * r},0a${r},${r} 0 1,0 ${-2 * r},0`;
    case 'person':
      return `M${-r},0a${r},${r} 0 1,0 ${2 * r},0a${r},${r} 0 1,0 ${-2 * r},0`;
  }
}

function ShapeIcon({ type, size = 14 }: { type: NodeType; size?: number }): JSX.Element {
  const r = size / 2 - 2;
  return (
    <svg width={size} height={size} viewBox={`${-size / 2} ${-size / 2} ${size} ${size}`} aria-hidden="true">
      <path
        d={shapePath(type, r)}
        fill={type === 'topic' ? 'none' : NODE_COLOURS[type]}
        stroke={NODE_COLOURS[type]}
        strokeWidth={2}
      />
    </svg>
  );
}

/** The team's memory as one picture: who decided what, where, and what it conflicts with. */
export function GraphView({ apiUrl, orgId }: { apiUrl: string; orgId: string }): JSX.Element {
  const [graph, setGraph] = useState<Graph | null>(null);
  const [failed, setFailed] = useState(false);
  const [hidden, setHidden] = useState<Set<NodeType>>(new Set());
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  // Nodes the reader has placed by hand. Double-click gives a node back to the layout.
  const [pinned, setPinned] = useState<Map<string, Point>>(new Map());
  const [view, setView] = useState<{ x: number; y: number; k: number }>({ x: 0, y: 0, k: 1 });
  const svgRef = useRef<SVGSVGElement>(null);
  const worldRef = useRef<SVGGElement>(null);
  const zoomRef = useRef<ZoomBehavior<SVGSVGElement, unknown> | null>(null);
  const viewRef = useRef(view);
  const dragEnd = useRef<{ id: string; x: number; y: number } | null>(null);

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
  const laidOut = useMemo(
    () => (visible ? layoutGraph(visible, { width: WIDTH, height: HEIGHT }) : new Map<string, Point>()),
    [visible],
  );
  const where = useCallback((id: string): Point | undefined => pinned.get(id) ?? laidOut.get(id), [pinned, laidOut]);
  const degree = useMemo(() => (visible ? degrees(visible) : new Map<string, number>()), [visible]);
  const byId = useMemo(() => new Map((graph?.nodes ?? []).map((n) => [n.id, n])), [graph]);
  const q = query.trim().toLowerCase();

  // What is one hop from the node in focus (selected, else hovered): they keep their labels
  // and full strength; with a selection, everything else steps back.
  const focus = selected ?? hovered;
  const near = useMemo(() => {
    const s = new Set<string>();
    if (focus === null || visible === null) return s;
    s.add(focus);
    for (const e of visible.edges) {
      if (e.source === focus) s.add(e.target);
      if (e.target === focus) s.add(e.source);
    }
    return s;
  }, [focus, visible]);

  const applyTransform = useCallback((t: ZoomTransform): void => {
    const svg = svgRef.current;
    const z = zoomRef.current;
    if (svg === null || z === null) return;
    select(svg).call(z.transform, t);
  }, []);

  /** The transform that frames the given points inside the canvas. */
  const fitTo = useCallback(
    (points: Point[]): ZoomTransform => {
      if (points.length === 0) return zoomIdentity;
      const xs = points.map((p) => p.x);
      const ys = points.map((p) => p.y);
      const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      const pad = 70;
      const k = Math.min(1.5, Math.max(0.3, Math.min((WIDTH - 2 * pad) / Math.max(maxX - minX, 1), (HEIGHT - 2 * pad) / Math.max(maxY - minY, 1))));
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      return zoomIdentity.translate(WIDTH / 2 - cx * k, HEIGHT / 2 - cy * k).scale(k);
    },
    [],
  );
  const fit = useCallback(() => {
    const pts = (visible?.nodes ?? []).map((n) => where(n.id)).filter((p): p is Point => p !== undefined);
    applyTransform(fitTo(pts));
  }, [visible, where, applyTransform, fitTo]);

  const ready = visible !== null && visible.nodes.length > 0;

  // Zoom and pan. Pressing on a node is the drag's, so the zoom stays out of its way; a
  // double-click unpins a node, so the zoom's own double-click is off.
  useEffect(() => {
    const svg = svgRef.current;
    if (svg === null) return;
    const z = d3Zoom<SVGSVGElement, unknown>()
      .extent([
        [0, 0],
        [WIDTH, HEIGHT],
      ])
      .scaleExtent([0.3, 6])
      .filter((event: Event) => {
        // The wheel zooms wherever the pointer is; only a press on a node is the drag's, not a pan.
        if (event.type === 'wheel') return true;
        const target = event.target as Element | null;
        if (target?.closest?.('[data-node-id]')) return false;
        return !(event as MouseEvent).button;
      })
      // During a gesture the transform goes straight to the DOM; React hears about it once, at
      // the end, so a pan or zoom does not re-render every node and edge on every tick.
      .on('zoom', (event: { transform: ZoomTransform }) => {
        const t = event.transform;
        viewRef.current = { x: t.x, y: t.y, k: t.k };
        worldRef.current?.setAttribute('transform', `translate(${t.x},${t.y}) scale(${t.k})`);
      })
      .on('end', () => setView(viewRef.current));
    zoomRef.current = z;
    select(svg).call(z).on('dblclick.zoom', null);
    return () => {
      select(svg).on('.zoom', null);
      zoomRef.current = null;
    };
  }, [ready]);

  // Frame the drawing whenever the set of nodes changes.
  useEffect(() => {
    if (ready) fit();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-frame on the nodes, not on every drag
  }, [laidOut]);

  // Dragging a node pins it where it is dropped.
  useEffect(() => {
    const svg = svgRef.current;
    const world = worldRef.current;
    if (svg === null || world === null) return;
    const behaviour = d3Drag<SVGGElement, unknown>()
      .container(world)
      .clickDistance(4)
      // Synthetic mouse events carry no window (tests, some assistive tech); d3 would throw on them.
      .filter((event: MouseEvent) => event.view !== null && !event.ctrlKey && !event.button)
      // The node and its edges follow the pointer in the DOM; the pin is committed on release.
      .on('drag', function (event: { x: number; y: number }) {
        const el = this as SVGGElement;
        const id = el.getAttribute('data-node-id');
        if (id === null) return;
        el.setAttribute('transform', `translate(${event.x},${event.y})`);
        for (const line of svg.querySelectorAll<SVGLineElement>('line[data-source]')) {
          if (line.dataset.source === id) {
            line.setAttribute('x1', String(event.x));
            line.setAttribute('y1', String(event.y));
          }
          if (line.dataset.target === id) {
            line.setAttribute('x2', String(event.x));
            line.setAttribute('y2', String(event.y));
          }
        }
        dragEnd.current = { id, x: event.x, y: event.y };
      })
      .on('end', () => {
        const last = dragEnd.current;
        dragEnd.current = null;
        if (last !== null) setPinned((m) => new Map(m).set(last.id, { x: last.x, y: last.y }));
      });
    select(svg).selectAll<SVGGElement, unknown>('g[data-node-id]').call(behaviour);
  }, [visible]);

  // Searching brings the first match to the middle of the canvas.
  useEffect(() => {
    if (q === '' || visible === null) return;
    const hit = visible.nodes.find((n) => n.label.toLowerCase().includes(q));
    const p = hit ? where(hit.id) : undefined;
    if (!p) return;
    const k = Math.max(view.k, 1.4);
    applyTransform(zoomIdentity.translate(WIDTH / 2 - p.x * k, HEIGHT / 2 - p.y * k).scale(k));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- centre when the search changes, not on every zoom
  }, [q]);

  const hoverOn = useCallback((id: string) => setHovered(id), []);
  const hoverOff = useCallback((id: string) => setHovered((h) => (h === id ? null : h)), []);
  const unpin = useCallback(
    (id: string) =>
      setPinned((m) => {
        if (!m.has(id)) return m;
        const next = new Map(m);
        next.delete(id);
        return next;
      }),
    [],
  );
  const nudge = useCallback(
    (id: string, dx: number, dy: number) =>
      setPinned((m) => {
        const p = m.get(id) ?? laidOut.get(id);
        return p ? new Map(m).set(id, { x: p.x + dx, y: p.y + dy }) : m;
      }),
    [laidOut],
  );

  if (failed) return <p className="p-6 text-fg-mid">The graph could not be loaded.</p>;
  if (visible === null) return <p className="p-6 text-fg-faint">Drawing your team’s memory…</p>;

  const node = selected ? byId.get(selected) : undefined;
  const zoomBy = (factor: number): void => {
    const svg = svgRef.current;
    const z = zoomRef.current;
    if (svg !== null && z !== null) select(svg).call(z.scaleBy, factor);
  };
  const counts = new Map<NodeType, number>();
  for (const n of graph?.nodes ?? []) counts.set(n.type, (counts.get(n.type) ?? 0) + 1);

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 p-4 md:p-6">
      <header className="flex flex-col gap-3">
        <div>
          <h1 className="text-xl font-semibold text-fg-bright">Team knowledge graph</h1>
          <p className="mt-0.5 text-xs text-fg-mid">
            Meetings, decisions, people, topics and documents, with conflicts drawn in red. Drag a node to pin it
            (double-click to release), scroll to zoom, choose a node to see what it rests on.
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
              className="flex cursor-pointer items-center gap-1.5 rounded-full border border-edge bg-ink-panel px-2.5 py-1 text-[12px] text-fg-mid has-[:checked]:text-fg has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-signal-info"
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
              <ShapeIcon type={t.type} />
              {t.label}
              <span className="text-fg-faint">{counts.get(t.type) ?? 0}</span>
            </label>
          ))}
          {graph?.truncated && <span className="text-[12px] text-signal-warn">Showing the most recent 300 items.</span>}
        </div>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="relative min-h-[24rem] overflow-hidden rounded-2xl border border-edge bg-ink-panel shadow-sm lg:col-span-8 lg:min-h-0">
          {visible.nodes.length === 0 ? (
            <p className="p-6 text-fg-faint">Nothing yet. Hold a meeting or upload a document, and it appears here.</p>
          ) : (
            <>
              <svg
                ref={svgRef}
                viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
                className="size-full cursor-grab touch-none active:cursor-grabbing"
                // A group, not an image: an image would hide the nodes inside it from assistive tech.
                role="group"
                aria-label="Knowledge graph"
              >
                <g ref={worldRef} transform={`translate(${viewRef.current.x},${viewRef.current.y}) scale(${viewRef.current.k})`}>
                  {visible.edges.map((e) => {
                    const a = where(e.source);
                    const b = where(e.target);
                    if (!a || !b) return null;
                    const touches = focus !== null && (e.source === focus || e.target === focus);
                    return (
                      <EdgeItem
                        key={`${e.source}-${e.target}-${e.type}`}
                        edge={e}
                        ax={a.x}
                        ay={a.y}
                        bx={b.x}
                        by={b.y}
                        faded={selected !== null && !touches}
                        k={view.k}
                      />
                    );
                  })}
                  {visible.nodes.map((n) => {
                    const p = where(n.id);
                    if (!p) return null;
                    const match = q === '' || n.label.toLowerCase().includes(q);
                    return (
                      <NodeItem
                        key={n.id}
                        node={n}
                        x={p.x}
                        y={p.y}
                        r={nodeRadius(n.type, degree.get(n.id) ?? 0)}
                        selected={selected === n.id}
                        dimmed={selected !== null && !near.has(n.id)}
                        match={match}
                        searching={q !== ''}
                        labelled={n.type === 'meeting' || near.has(n.id) || view.k >= LABEL_ZOOM || (q !== '' && match)}
                        pinned={pinned.has(n.id)}
                        k={view.k}
                        onSelect={setSelected}
                        onHover={hoverOn}
                        onLeave={hoverOff}
                        onUnpin={unpin}
                        onNudge={nudge}
                      />
                    );
                  })}
                </g>
              </svg>
              <div
                role="group"
                aria-label="Graph view controls"
                className="absolute right-3 top-3 flex items-center gap-1 rounded-xl border border-edge bg-ink-panel/90 p-1 shadow-sm"
              >
                <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => zoomBy(1.4)} className={CTRL}>
                  <Plus className="size-4" aria-hidden="true" />
                </button>
                <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => zoomBy(1 / 1.4)} className={CTRL}>
                  <Minus className="size-4" aria-hidden="true" />
                </button>
                <button type="button" onClick={fit} title="Fit everything in view" className={`${CTRL} gap-1 px-2 text-[12px]`}>
                  <Maximize className="size-3.5" aria-hidden="true" />
                  Fit
                </button>
                <button
                  type="button"
                  title="Release every pinned node and re-frame"
                  onClick={() => {
                    setPinned(new Map());
                    setSelected(null);
                    const pts = (visible?.nodes ?? []).map((n) => laidOut.get(n.id)).filter((p): p is Point => p !== undefined);
                    applyTransform(fitTo(pts));
                  }}
                  className={`${CTRL} gap-1 px-2 text-[12px]`}
                >
                  <RotateCcw className="size-3.5" aria-hidden="true" />
                  Reset
                </button>
              </div>
              <ul
                aria-label="Legend"
                className="absolute bottom-3 left-3 flex max-w-[calc(100%-1.5rem)] list-none flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-edge bg-ink-panel/90 px-3 py-1.5 text-[11px] text-fg-mid shadow-sm"
              >
                {TYPES.map((t) => (
                  <li key={t.type} className="flex items-center gap-1">
                    <ShapeIcon type={t.type} size={12} />
                    {t.label}
                  </li>
                ))}
                <li className="flex items-center gap-1">
                  <svg width="22" height="8" aria-hidden="true">
                    <line x1="0" y1="4" x2="22" y2="4" stroke="#f43f5e" strokeWidth="2.5" strokeDasharray="6 4" />
                  </svg>
                  Contradicts
                </li>
                <li className="flex items-center gap-1">
                  <svg width="22" height="8" aria-hidden="true">
                    <line x1="0" y1="4" x2="22" y2="4" stroke="#f59e0b" strokeWidth="2.5" strokeDasharray="6 4" />
                  </svg>
                  Updates
                </li>
              </ul>
            </>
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
                passage. Everything one step away stays lit; the rest steps back.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

const CTRL =
  'inline-flex items-center justify-center rounded-lg p-1.5 text-fg-mid hover:bg-ink-chip hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-signal-info';

const EdgeItem = memo(function EdgeItem({
  edge,
  ax,
  ay,
  bx,
  by,
  faded,
  k,
}: {
  edge: GraphEdge;
  ax: number;
  ay: number;
  bx: number;
  by: number;
  faded: boolean;
  k: number;
}): JSX.Element {
  const conflict = CONFLICT.has(edge.type);
  return (
    <line
      data-source={edge.source}
      data-target={edge.target}
      x1={ax}
      y1={ay}
      x2={bx}
      y2={by}
      opacity={faded ? 0.12 : 1}
      stroke={edge.type === 'contradicts' ? '#f43f5e' : edge.type === 'updates' ? '#f59e0b' : 'rgb(var(--c-edge-btn))'}
      strokeWidth={(conflict ? 2.5 : 1) / Math.sqrt(k)}
      strokeDasharray={edge.type === 'mentions' ? '3 3' : conflict ? '6 4' : undefined}
    />
  );
});

const NodeItem = memo(function NodeItem({
  node: n,
  x,
  y,
  r,
  selected,
  dimmed,
  match,
  searching,
  labelled,
  pinned,
  k,
  onSelect,
  onHover,
  onLeave,
  onUnpin,
  onNudge,
}: {
  node: GraphNode;
  x: number;
  y: number;
  r: number;
  selected: boolean;
  dimmed: boolean;
  match: boolean;
  searching: boolean;
  labelled: boolean;
  pinned: boolean;
  k: number;
  onSelect: (id: string) => void;
  onHover: (id: string) => void;
  onLeave: (id: string) => void;
  onUnpin: (id: string) => void;
  onNudge: (id: string, dx: number, dy: number) => void;
}): JSX.Element {
  return (
    <g
      data-node-id={n.id}
      role="button"
      tabIndex={0}
      aria-label={`${n.type}: ${n.label}`}
      aria-pressed={selected}
      data-match={String(searching && match)}
      data-pinned={String(pinned)}
      opacity={!match ? 0.25 : dimmed ? 0.2 : 1}
      transform={`translate(${x},${y})`}
      onClick={() => onSelect(n.id)}
      onDoubleClick={() => onUnpin(n.id)}
      onMouseEnter={() => onHover(n.id)}
      onMouseLeave={() => onLeave(n.id)}
      onFocus={() => onHover(n.id)}
      onBlur={() => onLeave(n.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(n.id);
        } else if (e.key === 'ArrowLeft') onNudge(n.id, -12, 0);
        else if (e.key === 'ArrowRight') onNudge(n.id, 12, 0);
        else if (e.key === 'ArrowUp') onNudge(n.id, 0, -12);
        else if (e.key === 'ArrowDown') onNudge(n.id, 0, 12);
        else if (e.key === 'Escape') onUnpin(n.id);
        else return;
        if (e.key.startsWith('Arrow')) e.preventDefault();
      }}
      className="cursor-pointer outline-none [&:focus-visible>path]:stroke-[rgb(var(--c-signal-info))]"
    >
      <title>{n.label}</title>
      <path
        d={shapePath(n.type, r + (selected ? 2 : 0))}
        fill={n.type === 'topic' ? 'rgb(var(--c-ink-panel))' : NODE_COLOURS[n.type]}
        stroke={selected ? 'rgb(var(--c-fg-bright))' : pinned ? 'rgb(var(--c-fg-mid))' : NODE_COLOURS[n.type]}
        strokeWidth={selected || pinned ? 2.5 : 1.5}
        strokeDasharray={pinned && !selected ? '2 2' : undefined}
      />
      {labelled && (
        <text
          x={r + 6}
          y={4}
          fontSize={10 / Math.sqrt(k)}
          fontWeight={n.type === 'meeting' ? 600 : 400}
          fill="rgb(var(--c-fg-mid))"
          stroke="rgb(var(--c-ink-panel))"
          strokeWidth={3}
          strokeLinejoin="round"
          paintOrder="stroke"
          pointerEvents="none"
        >
          {truncateLabel(n.label)}
        </text>
      )}
    </g>
  );
});
