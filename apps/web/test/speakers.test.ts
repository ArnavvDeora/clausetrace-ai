import { describe, it, expect } from 'vitest';
import { speakerColour, speakerOrder } from '../src/speakers.js';

describe('speakerColour', () => {
  const order = ['Priya', 'Dev', 'Arun', 'Sam', 'Mei', 'Jo'];

  it('gives each of the first six speakers a colour of their own', () => {
    expect(new Set(order.map((n) => speakerColour(n, order))).size).toBe(6);
  });

  it('keeps a speaker’s colour as others join', () => {
    expect(speakerColour('Dev', ['Priya', 'Dev'])).toBe(speakerColour('Dev', order));
  });

  it('greys out an unknown speaker', () => {
    expect(speakerColour(null, order)).toBe('text-fg-ghost');
  });
});

describe('speakerOrder', () => {
  it('lists speakers in the order they first spoke', () => {
    expect(
      speakerOrder([{ speaker: 'Dev' }, { speaker: null }, { speaker: 'Priya' }, { speaker: 'Dev' }]),
    ).toEqual(['Dev', 'Priya']);
  });
});
