import type { JSX } from 'react';
import type { GraphEdge, GraphNode } from '../api.js';
import { hrefFor, linkProps } from '../nav.js';

const VERB: Record<GraphEdge['type'], string> = {
  spoke_in: 'Spoke in',
  decided_in: 'Decided in',
  owns: 'Owns',
  action_of: 'From',
  mentions: 'Mentions',
  contradicts: 'Contradicts',
  updates: 'Updates',
};

/** Everything a node stands on: what was said, and what it is connected to and why. */
export function NodePanel({
  node,
  edges,
  nodes,
  onClose,
}: {
  node: GraphNode;
  edges: GraphEdge[];
  nodes: Map<string, GraphNode>;
  onClose: () => void;
}): JSX.Element {
  const out = edges.filter((e) => e.source === node.id);
  const into = edges.filter((e) => e.target === node.id);
  return (
    <aside aria-label={node.label} className="flex min-h-0 flex-col gap-3 overflow-y-auto">
      <div className="flex items-start gap-2">
        <span className="rounded-full bg-ink-chip px-2 py-0.5 text-[10px] font-semibold uppercase text-fg-mid">{node.type}</span>
        <button type="button" onClick={onClose} className="ml-auto text-[12px] text-fg-mid" aria-label="Close">
          ✕
        </button>
      </div>
      <h3 className="text-[16px] font-semibold text-fg-bright">{node.label}</h3>
      {node.meetingId && (
        <a {...linkProps({ view: 'meeting', meetingId: node.meetingId })} className="text-[13px] text-signal-info hover:underline">
          Open the meeting →
        </a>
      )}
      {node.documentId && (
        <a href={`${hrefFor({ view: 'documents' })}#document-${node.documentId}`} className="text-[13px] text-signal-info hover:underline">
          Show in your documents →
        </a>
      )}
      <h4 className="text-[11px] font-semibold uppercase tracking-label text-fg-faint">Evidence</h4>
      {node.evidence.length === 0 && (
        <p className="text-[13px] text-fg-faint">No quoted evidence is stored for this node; its links are below.</p>
      )}
      {node.evidence.length > 0 && (
        <section className="flex flex-col gap-2">
          {node.evidence.map((e, i) => (
            <blockquote key={i} className="border-l-2 border-edge-strong pl-2 text-[13px] text-fg-body">
              <span className="font-mono text-[10px] uppercase text-fg-faint">{e.label}</span>
              <br />“{e.text}”
            </blockquote>
          ))}
        </section>
      )}
      <ul className="flex flex-col gap-1.5 text-[13px] text-fg-mid">
        {out.map((e) => (
          <li key={`o-${e.target}-${e.type}`}>
            {VERB[e.type]} {nodes.get(e.target)?.label ?? e.target}
            {e.reason && <span className="block text-[12px] text-fg-faint">{e.reason}</span>}
          </li>
        ))}
        {into.map((e) => (
          <li key={`i-${e.source}-${e.type}`}>
            {nodes.get(e.source)?.label ?? e.source} · {VERB[e.type].toLowerCase()} this
            {e.reason && <span className="block text-[12px] text-fg-faint">{e.reason}</span>}
          </li>
        ))}
      </ul>
    </aside>
  );
}
