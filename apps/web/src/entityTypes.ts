import type { EntityType } from '@clausetrace/shared';

export interface EntityTypeStyle {
  /** Tailwind text colour class, used for chips and highlights alike. */
  color: string;
  /**
   * Tailwind underline style. The non-colour carrier: it runs inline inside a
   * sentence without injecting a character into what was actually said, which a
   * leading glyph or a trailing tag would. Its job is to make entity-vs-prose
   * unmistakable at three metres; telling the five styles apart is a closer read,
   * which is what the chip legend and the glyph are for.
   */
  underline: string;
  /** Decoration colour, needed separately wherever the text itself is transparent. */
  decoration: string;
  /** Carried alongside colour so the type survives colour blindness and greyscale. */
  glyph: string;
  label: string;
}

/**
 * The single place a type's appearance is decided. Legend, chip and inline highlight
 * all read from here, so they cannot drift apart (§8.3).
 */
export const ENTITY_TYPE_STYLES: Record<EntityType, EntityTypeStyle> = {
  ERROR_CODE: {
    color: 'text-ent-err',
    underline: 'decoration-solid',
    decoration: 'decoration-ent-err',
    glyph: '!',
    label: 'Error code',
  },
  STACK_TRACE: {
    color: 'text-ent-stack',
    underline: 'decoration-double',
    decoration: 'decoration-ent-stack',
    glyph: '⌁',
    label: 'Stack trace',
  },
  FILE_PATH: {
    color: 'text-ent-file',
    underline: 'decoration-dotted',
    decoration: 'decoration-ent-file',
    glyph: '/',
    label: 'File path',
  },
  API_ENDPOINT: {
    color: 'text-ent-ep',
    underline: 'decoration-dashed',
    decoration: 'decoration-ent-ep',
    glyph: '→',
    label: 'Endpoint',
  },
  SERVICE_NAME: {
    color: 'text-ent-svc',
    underline: 'decoration-wavy',
    decoration: 'decoration-ent-svc',
    glyph: '◆',
    label: 'Service',
  },
  TECH: {
    color: 'text-ent-tech',
    underline: 'decoration-solid',
    decoration: 'decoration-ent-tech',
    glyph: '⚙',
    label: 'Technology',
  },
  IDENTIFIER: {
    color: 'text-ent-ident',
    underline: 'decoration-dotted',
    decoration: 'decoration-ent-ident',
    glyph: '_',
    label: 'Identifier',
  },
  METRIC: {
    color: 'text-ent-metric',
    underline: 'decoration-dashed',
    decoration: 'decoration-ent-metric',
    glyph: '≈',
    label: 'Metric',
  },
  QUANTITY: {
    color: 'text-ent-qty',
    underline: 'decoration-solid',
    decoration: 'decoration-ent-qty',
    glyph: '#',
    label: 'Quantity',
  },
  VERSION: {
    color: 'text-ent-version',
    underline: 'decoration-double',
    decoration: 'decoration-ent-version',
    glyph: 'v',
    label: 'Version',
  },
  INSTANCE: {
    color: 'text-ent-inst',
    underline: 'decoration-dashed',
    decoration: 'decoration-ent-inst',
    glyph: '▣',
    label: 'Instance type',
  },
  HTTP_STATUS: {
    color: 'text-ent-http',
    underline: 'decoration-wavy',
    decoration: 'decoration-ent-http',
    glyph: '⇄',
    label: 'HTTP status',
  },
};

export function styleFor(type: EntityType): EntityTypeStyle {
  return ENTITY_TYPE_STYLES[type];
}
