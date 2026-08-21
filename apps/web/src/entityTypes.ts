import type { EntityType } from '@clausetrace/shared';

export interface EntityTypeStyle {
  /** Tailwind text colour class, used for chips and highlights alike. */
  color: string;
  /** Carried alongside colour so the type survives colour blindness and greyscale. */
  glyph: string;
  label: string;
}

/**
 * The single place a type's appearance is decided. Legend, chip and inline highlight
 * all read from here, so they cannot drift apart (§8.3).
 */
export const ENTITY_TYPE_STYLES: Record<EntityType, EntityTypeStyle> = {
  ERROR_CODE: { color: 'text-rose-300', glyph: '!', label: 'Error code' },
  STACK_TRACE: { color: 'text-amber-300', glyph: '⌁', label: 'Stack trace' },
  FILE_PATH: { color: 'text-sky-300', glyph: '/', label: 'File path' },
  API_ENDPOINT: { color: 'text-violet-300', glyph: '→', label: 'Endpoint' },
  SERVICE_NAME: { color: 'text-emerald-300', glyph: '◆', label: 'Service' },
};

export function styleFor(type: EntityType): EntityTypeStyle {
  return ENTITY_TYPE_STYLES[type];
}
