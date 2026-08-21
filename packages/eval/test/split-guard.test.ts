import { describe, it, expect } from 'vitest';
import { requireFinalForTest } from '../src/index.js';

describe('requireFinalForTest', () => {
  it('allows the dev split freely', () => {
    expect(() => requireFinalForTest('dev', [])).not.toThrow();
  });

  it('refuses the test split without --final', () => {
    // §7.7: the test split is touched once, at the end. A rule that depends on
    // remembering is a rule that lapses under deadline.
    expect(() => requireFinalForTest('test', [])).toThrow(/--final/);
  });

  it('allows the test split with --final', () => {
    expect(() => requireFinalForTest('test', ['--final'])).not.toThrow();
  });

  it('ignores --final on the dev split', () => {
    expect(() => requireFinalForTest('dev', ['--final'])).not.toThrow();
  });
});
