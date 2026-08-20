import { EntityTypeSchema } from '@clausetrace/shared';

/**
 * Re-exported from the shared schema rather than declared here. Phase 3 declared a
 * second, conflicting list — dropping STACK_TRACE and inventing VERSION — which the
 * database enum then inherited. One source, so that cannot recur.
 */
export const ENTITY_TYPES = EntityTypeSchema.options;

export type EntityType = (typeof ENTITY_TYPES)[number];

export interface ExtractedEntity {
  type: EntityType;
  /** Comparison key. Two mentions match iff their canonical values are equal. */
  canonicalValue: string;
  /** Exactly as it appeared, for the evidence trail. */
  rawValue: string;
  start: number;
  end: number;
}
