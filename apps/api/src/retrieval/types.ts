import type { EntityType } from '@clausetrace/extract';

export interface QueryEntity {
  type: EntityType;
  canonicalValue: string;
}

export interface RankedDoc {
  docId: string;
  score: number;
}

export type ArmName = 'entity' | 'lexical' | 'semantic';

export type DocSource = 'MINED_PUBLIC' | 'SYNTHETIC' | 'AUTHORED' | 'MEETING' | 'DECISION' | 'DOCUMENT';

/**
 * Which memory a live meeting may draw on: its own team's and the public corpus,
 * never its own documents, and only the sources its playbook allows.
 */
export interface SearchScope {
  orgId: string;
  excludeMeetingId?: string;
  sources?: DocSource[];
}
