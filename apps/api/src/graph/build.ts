// apps/api/src/graph/build.ts
export type NodeType = 'person' | 'meeting' | 'decision' | 'action' | 'document' | 'topic';
export type EdgeType = 'spoke_in' | 'decided_in' | 'owns' | 'action_of' | 'mentions' | 'contradicts' | 'updates';

export interface Evidence { label: string; text: string }
export interface GraphNode {
  id: string;
  type: NodeType;
  label: string;
  date?: string;
  meetingId?: string;
  documentId?: string;
  evidence: Evidence[];
}
export interface GraphEdge { source: string; target: string; type: EdgeType; reason?: string }
export interface Graph { nodes: GraphNode[]; edges: GraphEdge[]; truncated: boolean }

export interface GraphRows {
  meetings: Array<{ id: string; title: string; createdAt: string; summary: string | null }>;
  speakers: Array<{ meetingId: string; speaker: string; lines: number }>;
  decisions: Array<{ id: string; meetingId: string; text: string; createdAt: string; lines: Array<{ speaker: string | null; text: string }> }>;
  actions: Array<{ id: string; meetingId: string; text: string; owner: string | null; status: string }>;
  documents: Array<{ id: string; filename: string; uploadedAt: string; passages: Array<{ locator: string; text: string }> }>;
  mentions: Array<{ from: { kind: 'meeting' | 'document'; id: string }; type: string; value: string }>;
  conflicts: Array<{
    meetingId: string;
    decision: string;
    relation: 'contradicts' | 'updates';
    reason: string;
    against:
      | { kind: 'decision'; meetingId: string; text: string }
      | { kind: 'document'; documentId: string; locator: string; text: string };
  }>;
}

/** Past this a force layout is a hairball, not a picture. */
export const MAX_NODES = 300;

const personId = (name: string): string => `person:${name.trim().toLowerCase()}`;

export function buildGraph(rows: GraphRows, opts: { focus?: string; maxNodes?: number } = {}): Graph {
  const nodes = new Map<string, GraphNode>();
  const edges: GraphEdge[] = [];
  const add = (n: GraphNode): void => {
    if (!nodes.has(n.id)) nodes.set(n.id, n);
  };
  const link = (source: string, target: string, type: EdgeType, reason?: string): void => {
    if (!edges.some((e) => e.source === source && e.target === target && e.type === type)) {
      edges.push(reason === undefined ? { source, target, type } : { source, target, type, reason });
    }
  };
  const person = (name: string): string => {
    const id = personId(name);
    add({ id, type: 'person', label: name.trim(), evidence: [] });
    return id;
  };

  for (const m of rows.meetings) {
    add({ id: `meeting:${m.id}`, type: 'meeting', label: m.title, date: m.createdAt, meetingId: m.id, evidence: m.summary ? [{ label: 'Summary', text: m.summary }] : [] });
  }
  for (const s of rows.speakers) {
    if (s.speaker.trim() === '' || !nodes.has(`meeting:${s.meetingId}`)) continue;
    link(person(s.speaker), `meeting:${s.meetingId}`, 'spoke_in');
  }
  const decisionByText = new Map<string, string>();
  for (const d of rows.decisions) {
    const id = `decision:${d.id}`;
    add({ id, type: 'decision', label: d.text, date: d.createdAt, meetingId: d.meetingId, evidence: d.lines.map((l) => ({ label: l.speaker ?? 'Someone', text: l.text })) });
    decisionByText.set(`${d.meetingId}|${d.text}`, id);
    link(id, `meeting:${d.meetingId}`, 'decided_in');
  }
  for (const a of rows.actions) {
    const id = `action:${a.id}`;
    add({ id, type: 'action', label: a.text, meetingId: a.meetingId, evidence: [{ label: 'Status', text: a.status }] });
    link(id, `meeting:${a.meetingId}`, 'action_of');
    if (a.owner && a.owner.trim() !== '') link(person(a.owner), id, 'owns');
  }
  for (const doc of rows.documents) {
    add({ id: `document:${doc.id}`, type: 'document', label: doc.filename, date: doc.uploadedAt, documentId: doc.id, evidence: doc.passages.map((p) => ({ label: p.locator || doc.filename, text: p.text })) });
  }

  // A topic earns a node only by joining two things; one mention is noise. A young team's
  // graph has too few nodes for two meetings to share anything, so below this size a single
  // mention is enough, or the first meeting would show no topics at all.
  const MIN_NODES_FOR_STRICT_TOPICS = 15;
  const minLinks = nodes.size < MIN_NODES_FOR_STRICT_TOPICS ? 1 : 2;
  const topicLinks = new Map<string, Set<string>>();
  for (const m of rows.mentions) {
    const from = `${m.from.kind}:${m.from.id}`;
    if (!nodes.has(from)) continue;
    const id = `topic:${m.type}:${m.value}`;
    topicLinks.set(id, (topicLinks.get(id) ?? new Set()).add(from));
  }
  for (const [id, froms] of topicLinks) {
    if (froms.size < minLinks) continue;
    add({ id, type: 'topic', label: id.split(':').slice(2).join(':'), evidence: [] });
    for (const from of froms) link(from, id, 'mentions');
  }

  // A conflict carries the wording the live checker saw. When the meeting is still open,
  // or the decision was reworded at close, no decision row matches; the conflict then gets
  // a decision node of its own, so its edge is not lost.
  const conflictDecisions = new Map<string, number>();
  for (const c of rows.conflicts) {
    let from = decisionByText.get(`${c.meetingId}|${c.decision}`);
    const to = c.against.kind === 'decision' ? decisionByText.get(`${c.against.meetingId}|${c.against.text}`) : `document:${c.against.documentId}`;
    if (to === undefined || !nodes.has(to)) continue;
    if (from === undefined) {
      if (!nodes.has(`meeting:${c.meetingId}`)) continue;
      const n = conflictDecisions.get(c.meetingId) ?? 0;
      conflictDecisions.set(c.meetingId, n + 1);
      from = `decision:conflict:${c.meetingId}:${n}`;
      add({ id: from, type: 'decision', label: c.decision, meetingId: c.meetingId, evidence: [{ label: 'Reason', text: c.reason }] });
      decisionByText.set(`${c.meetingId}|${c.decision}`, from);
      link(from, `meeting:${c.meetingId}`, 'decided_in');
    }
    link(from, to, c.relation, c.reason);
  }

  let kept = [...nodes.values()];
  let truncated = false;

  if (opts.focus !== undefined && nodes.has(opts.focus)) {
    // A frontier per hop, so one pass over the edges cannot reach further than one hop.
    const near = new Set([opts.focus]);
    let frontier = new Set([opts.focus]);
    for (let hop = 0; hop < 2; hop++) {
      const next = new Set<string>();
      for (const e of edges) {
        if (frontier.has(e.source) && !near.has(e.target)) next.add(e.target);
        if (frontier.has(e.target) && !near.has(e.source)) next.add(e.source);
      }
      for (const id of next) near.add(id);
      frontier = next;
    }
    kept = kept.filter((n) => near.has(n.id));
  }

  const max = opts.maxNodes ?? MAX_NODES;
  if (kept.length > max) {
    truncated = true;
    kept = kept.filter((n) => n.type !== 'topic');
    // Oldest meetings go first, taking their decisions and actions with them.
    const meetingsOldestFirst = kept.filter((n) => n.type === 'meeting').sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''));
    for (const m of meetingsOldestFirst) {
      if (kept.length <= max) break;
      kept = kept.filter((n) => n.id !== m.id && n.meetingId !== m.meetingId);
    }
    // People left with no meeting or action are dropped with them.
    const linked = new Set(edges.filter((e) => kept.some((n) => n.id === e.target)).map((e) => e.source));
    kept = kept.filter((n) => n.type !== 'person' || linked.has(n.id));
    kept = kept.slice(0, max);
  }

  const ids = new Set(kept.map((n) => n.id));
  return { nodes: kept, edges: edges.filter((e) => ids.has(e.source) && ids.has(e.target)), truncated };
}
