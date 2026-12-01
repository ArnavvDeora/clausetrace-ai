// apps/api/test/graph/build.test.ts
import { describe, it, expect } from 'vitest';
import { buildGraph, type GraphRows } from '../../src/graph/build.js';

const rows = (): GraphRows => ({
  meetings: [
    { id: 'm1', title: 'Retention planning', createdAt: '2026-11-01T10:00:00Z', summary: 'Agreed log retention.' },
    { id: 'm2', title: 'Cost review', createdAt: '2026-11-10T10:00:00Z', summary: null },
  ],
  speakers: [
    { meetingId: 'm1', speaker: 'Priya', lines: 5 },
    { meetingId: 'm2', speaker: 'priya ', lines: 3 },
    { meetingId: 'm2', speaker: 'Arjun', lines: 2 },
  ],
  decisions: [
    { id: 'd1', meetingId: 'm1', text: 'Keep logs for 90 days', createdAt: '2026-11-01T10:05:00Z', lines: [{ speaker: 'Priya', text: "Let's keep them 90 days." }] },
    { id: 'd2', meetingId: 'm2', text: 'Delete logs after 7 days', createdAt: '2026-11-10T10:05:00Z', lines: [] },
  ],
  actions: [{ id: 'a1', meetingId: 'm2', text: 'Change the log TTL', owner: 'Arjun', status: 'open' }],
  documents: [{ id: 'doc1', filename: 'data-policy.md', uploadedAt: '2026-10-20T00:00:00Z', passages: [{ locator: 'Retention', text: 'Logs are retained for 90 days.' }] }],
  mentions: [
    { from: { kind: 'meeting', id: 'm1' }, type: 'SERVICE_NAME', value: 'log-shipper' },
    { from: { kind: 'document', id: 'doc1' }, type: 'SERVICE_NAME', value: 'log-shipper' },
    { from: { kind: 'meeting', id: 'm2' }, type: 'SERVICE_NAME', value: 'billing-api' },
  ],
  conflicts: [
    { meetingId: 'm2', decision: 'Delete logs after 7 days', relation: 'contradicts', reason: 'Earlier: 90 days.', against: { kind: 'decision', meetingId: 'm1', text: 'Keep logs for 90 days' } },
    { meetingId: 'm2', decision: 'Delete logs after 7 days', relation: 'contradicts', reason: 'Policy says 90 days.', against: { kind: 'document', documentId: 'doc1', locator: 'Retention', text: 'Logs are retained for 90 days.' } },
  ],
});

const ids = (g: ReturnType<typeof buildGraph>) => g.nodes.map((n) => n.id).sort();
const edge = (g: ReturnType<typeof buildGraph>, s: string, t: string) => g.edges.find((e) => e.source === s && e.target === t);

describe('buildGraph', () => {
  it('turns people, meetings, decisions, actions, documents and shared topics into nodes', () => {
    const g = buildGraph(rows());
    expect(ids(g)).toEqual(
      [
        'action:a1', 'decision:d1', 'decision:d2', 'document:doc1', 'meeting:m1', 'meeting:m2',
        'person:arjun', 'person:priya', 'topic:SERVICE_NAME:billing-api', 'topic:SERVICE_NAME:log-shipper',
      ].sort(),
    );
    expect(g.truncated).toBe(false);
  });

  it('merges a person across meetings whatever the case or spacing of their name', () => {
    const g = buildGraph(rows());
    expect(edge(g, 'person:priya', 'meeting:m1')?.type).toBe('spoke_in');
    expect(edge(g, 'person:priya', 'meeting:m2')?.type).toBe('spoke_in');
    expect(g.nodes.find((n) => n.id === 'person:priya')?.label).toBe('Priya');
  });

  it('links decisions, actions and owners to their meetings', () => {
    const g = buildGraph(rows());
    expect(edge(g, 'decision:d1', 'meeting:m1')?.type).toBe('decided_in');
    expect(edge(g, 'action:a1', 'meeting:m2')?.type).toBe('action_of');
    expect(edge(g, 'person:arjun', 'action:a1')?.type).toBe('owns');
  });

  it('keeps a topic that links only one thing while the graph is small (under 15 nodes)', () => {
    expect(ids(buildGraph(rows()))).toContain('topic:SERVICE_NAME:billing-api');
  });

  it('drops a topic that links only one thing once the graph is large enough to be noisy', () => {
    const r = rows();
    for (let i = 0; i < 12; i++) {
      r.decisions.push({ id: `x${i}`, meetingId: 'm1', text: `Decision ${i}`, createdAt: '2026-11-02T10:00:00Z', lines: [] });
    }
    const g = buildGraph(r);
    expect(g.nodes.length).toBeGreaterThanOrEqual(15);
    expect(ids(g)).not.toContain('topic:SERVICE_NAME:billing-api');
    expect(ids(g)).toContain('topic:SERVICE_NAME:log-shipper');
  });

  it('draws conflicts to the earlier decision and to the document, with their reasons', () => {
    const g = buildGraph(rows());
    expect(edge(g, 'decision:d2', 'decision:d1')).toMatchObject({ type: 'contradicts', reason: 'Earlier: 90 days.' });
    expect(edge(g, 'decision:d2', 'document:doc1')).toMatchObject({ type: 'contradicts', reason: 'Policy says 90 days.' });
  });

  it('keeps a conflict whose decision was reworded or is still live, as its own decision node', () => {
    const r = rows();
    r.conflicts = [
      { meetingId: 'm2', decision: 'Purge logs weekly', relation: 'contradicts', reason: 'Policy says 90 days.', against: { kind: 'document', documentId: 'doc1', locator: 'Retention', text: 'Logs are retained for 90 days.' } },
      { meetingId: 'm2', decision: 'Purge logs weekly', relation: 'contradicts', reason: 'Earlier: 90 days.', against: { kind: 'decision', meetingId: 'm1', text: 'Keep logs for 90 days' } },
    ];
    const g = buildGraph(r);
    const node = g.nodes.find((n) => n.type === 'decision' && n.label === 'Purge logs weekly');
    expect(node).toMatchObject({ meetingId: 'm2', evidence: [{ label: 'Reason', text: 'Policy says 90 days.' }] });
    expect(g.nodes.filter((n) => n.label === 'Purge logs weekly')).toHaveLength(1);
    expect(edge(g, node!.id, 'document:doc1')).toMatchObject({ type: 'contradicts', reason: 'Policy says 90 days.' });
    expect(edge(g, node!.id, 'decision:d1')).toMatchObject({ type: 'contradicts' });
    expect(edge(g, node!.id, 'meeting:m2')?.type).toBe('decided_in');
  });

  it('carries evidence a person can read', () => {
    const g = buildGraph(rows());
    expect(g.nodes.find((n) => n.id === 'decision:d1')?.evidence).toEqual([{ label: 'Priya', text: "Let's keep them 90 days." }]);
    expect(g.nodes.find((n) => n.id === 'document:doc1')?.evidence).toEqual([{ label: 'Retention', text: 'Logs are retained for 90 days.' }]);
  });

  it('caps the node count, dropping topics first, then the oldest meetings with their decisions and actions', () => {
    const g = buildGraph(rows(), { maxNodes: 6 });
    expect(g.truncated).toBe(true);
    expect(g.nodes.length).toBeLessThanOrEqual(6);
    expect(ids(g)).not.toContain('topic:SERVICE_NAME:log-shipper');
    expect(ids(g)).toContain('meeting:m2');
    expect(ids(g)).not.toContain('meeting:m1');
    expect(ids(g)).not.toContain('decision:d1');
    for (const e of g.edges) {
      expect(ids(g)).toContain(e.source);
      expect(ids(g)).toContain(e.target);
    }
  });

  it('with a focus, returns that node and its neighbours two hops out', () => {
    const g = buildGraph(rows(), { focus: 'action:a1' });
    expect(ids(g)).toEqual(['action:a1', 'decision:d2', 'meeting:m2', 'person:arjun', 'person:priya', 'topic:SERVICE_NAME:billing-api'].sort());
  });
});
