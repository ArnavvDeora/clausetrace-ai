import { z } from 'zod';

/** What a team says a document is; the brief and every citation read it. */
export const DOCUMENT_KINDS = ['policy', 'design', 'incident', 'runbook', 'plan', 'other'] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];
export const DocumentKindSchema = z.enum(DOCUMENT_KINDS);

const LABELS: Record<DocumentKind, string> = {
  policy: 'policy',
  design: 'design doc',
  incident: 'incident report',
  runbook: 'runbook',
  plan: 'plan',
  other: 'document',
};

export const documentKindLabel = (kind: DocumentKind): string => LABELS[kind];

/** "design doc · section 3": what a citation shows (spec §4). */
export function citationLabel(kind: DocumentKind | null | undefined, locator: string | null | undefined): string {
  const label = LABELS[kind ?? 'other'];
  return locator ? `${label} · ${locator}` : label;
}

/** The brief reads attached documents in this order: incident and design first. */
export const BRIEF_KIND_ORDER: readonly DocumentKind[] = ['incident', 'design', 'policy', 'runbook', 'plan', 'other'];
