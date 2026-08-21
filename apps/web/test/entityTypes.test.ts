import { describe, it, expect } from 'vitest';
import { EntityTypeSchema } from '@clausetrace/shared';
import { ENTITY_TYPE_STYLES, styleFor } from '../src/entityTypes.js';

describe('entity type styles', () => {
  it('covers every type in the shared vocabulary', () => {
    // Adding a type to the vocabulary without giving it a colour and glyph is a
    // silent rendering hole; this is what turns it into a failing test.
    expect(Object.keys(ENTITY_TYPE_STYLES).sort()).toEqual([...EntityTypeSchema.options].sort());
  });

  it('gives every type a non-empty glyph and label, never colour alone', () => {
    for (const style of Object.values(ENTITY_TYPE_STYLES)) {
      expect(style.glyph.length).toBeGreaterThan(0);
      expect(style.label.length).toBeGreaterThan(0);
    }
  });

  it('gives every type a distinct colour', () => {
    const colors = Object.values(ENTITY_TYPE_STYLES).map((s) => s.color);
    expect(new Set(colors).size).toBe(colors.length);
  });

  it('gives every type a distinct glyph, so greyscale still distinguishes them', () => {
    const glyphs = Object.values(ENTITY_TYPE_STYLES).map((s) => s.glyph);
    expect(new Set(glyphs).size).toBe(glyphs.length);
  });

  it('looks a style up by type', () => {
    expect(styleFor('ERROR_CODE').label).toBe('Error code');
  });
});
