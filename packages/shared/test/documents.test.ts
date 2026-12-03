import { describe, it, expect } from 'vitest';
import {
  BRIEF_KIND_ORDER,
  BriefSourceSchema,
  ContradictionEventSchema,
  DOCUMENT_KINDS,
  RecommendationSchema,
  citationLabel,
  documentKindLabel,
} from '../src/index.js';

describe('document kinds', () => {
  it('are the six the spec names, "other" last', () => {
    expect(DOCUMENT_KINDS).toEqual(['policy', 'design', 'incident', 'runbook', 'plan', 'other']);
  });

  it('read as words in a citation', () => {
    expect(documentKindLabel('design')).toBe('design doc');
    expect(documentKindLabel('incident')).toBe('incident report');
    expect(documentKindLabel('other')).toBe('document');
    expect(citationLabel('design', 'section 3')).toBe('design doc · section 3');
    expect(citationLabel('policy', '')).toBe('policy');
    expect(citationLabel(null, 'p. 4')).toBe('document · p. 4');
  });

  it('puts incident and design first for the brief', () => {
    expect(BRIEF_KIND_ORDER.slice(0, 2)).toEqual(['incident', 'design']);
    expect([...BRIEF_KIND_ORDER].sort()).toEqual([...DOCUMENT_KINDS].sort());
  });
});

describe('events that cite a document', () => {
  it('a contradiction may name the document kind, and old events still parse', () => {
    const base = {
      type: 'memory:contradiction',
      meetingId: '3f8a1c2e-0000-4000-8000-000000000001',
      seq: '1-0',
      decision: 'Access tokens last one hour',
      segmentIds: ['s1'],
      relation: 'updates',
      reason: 'The design doc says 15 minutes.',
      previous: { docId: 'k1', title: 'auth.md · Tokens', date: '2026-11-01', meetingId: null, kind: 'document' },
    };
    expect(ContradictionEventSchema.parse(base).previous.docKind).toBeUndefined();
    const withKind = { ...base, previous: { ...base.previous, docKind: 'design' } };
    expect(ContradictionEventSchema.parse(withKind).previous.docKind).toBe('design');
  });

  it('a brief source may be an attached document', () => {
    const s = BriefSourceSchema.parse({ n: 1, kind: 'document', title: 'auth.md', date: '2026-11-01', meetingId: null, docKind: 'design' });
    expect(s).toMatchObject({ kind: 'document', docKind: 'design' });
  });

  it('a recommendation may cite a passage', () => {
    const r = RecommendationSchema.parse({
      id: 'r-1',
      kind: 'advice',
      text: 'Check the token lifetime in the design doc.',
      segmentIds: ['s1'],
      cites: { docId: 'k1', label: 'design doc · Tokens' },
    });
    expect(r.cites).toEqual({ docId: 'k1', label: 'design doc · Tokens' });
  });
});
