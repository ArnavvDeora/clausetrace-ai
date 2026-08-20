export const ENTITY_TYPES = [
  'ERROR_CODE',
  'FILE_PATH',
  'API_ENDPOINT',
  'SERVICE_NAME',
  'VERSION',
] as const;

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
