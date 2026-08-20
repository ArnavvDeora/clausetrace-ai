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
