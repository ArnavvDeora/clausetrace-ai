import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { HighlightedText, splitByMentions } from '../src/components/HighlightedText.js';
import type { IndexedMention } from '../src/store/incidentStore.js';

const mention = (
  charStart: number,
  charEnd: number,
  entityId = 'ERROR_CODE:ERR_5011',
): IndexedMention => ({
  segmentId: 's-1',
  charStart,
  charEnd,
  entityType: 'ERROR_CODE',
  entityId,
});

describe('splitByMentions', () => {
  it('returns the whole text as one unhighlighted piece when there are no mentions', () => {
    expect(splitByMentions('the pool ran dry', [])).toEqual([
      { text: 'the pool ran dry', mention: null },
    ]);
  });

  it('splits around a single mention', () => {
    const parts = splitByMentions('saw ERR_5011 today', [mention(4, 12)]);
    expect(parts.map((p) => p.text)).toEqual(['saw ', 'ERR_5011', ' today']);
    expect(parts[1]?.mention).not.toBeNull();
  });

  it('handles a mention at the very start', () => {
    const parts = splitByMentions('ERR_5011 again', [mention(0, 8)]);
    expect(parts.map((p) => p.text)).toEqual(['ERR_5011', ' again']);
  });

  it('handles adjacent mentions with no gap between them', () => {
    const parts = splitByMentions('abcdef', [mention(0, 3), mention(3, 6)]);
    expect(parts.map((p) => p.text)).toEqual(['abc', 'def']);
  });

  it('drops a mention that overlaps one already taken', () => {
    // The server should not send these, but a wrong render is worse than a missed
    // highlight, and overlapping spans would duplicate text.
    const parts = splitByMentions('abcdef', [mention(0, 4), mention(2, 6)]);
    expect(parts.map((p) => p.text).join('')).toBe('abcdef');
  });

  it('ignores offsets past the end of the text', () => {
    expect(splitByMentions('short', [mention(10, 20)])).toEqual([
      { text: 'short', mention: null },
    ]);
  });

  it('ignores a zero-width mention', () => {
    expect(splitByMentions('short', [mention(2, 2)])).toEqual([{ text: 'short', mention: null }]);
  });

  it('never loses or duplicates a character', () => {
    const text = 'checkout-api returned ERR_5011 from /api/pay';
    const parts = splitByMentions(text, [mention(0, 12), mention(22, 30)]);
    expect(parts.map((p) => p.text).join('')).toBe(text);
  });

  it('handles mentions arriving out of order', () => {
    const parts = splitByMentions('abcdef', [mention(3, 6), mention(0, 3)]);
    expect(parts.map((p) => p.text)).toEqual(['abc', 'def']);
  });
});

describe('HighlightedText', () => {
  it('renders plain text when nothing is highlighted', () => {
    render(<HighlightedText text="the pool ran dry" mentions={[]} />);
    expect(screen.getByText('the pool ran dry')).toBeInTheDocument();
  });

  it('marks a highlighted span with its entity type', () => {
    render(<HighlightedText text="saw ERR_5011 today" mentions={[mention(4, 12)]} />);
    const mark = screen.getByTestId('entity-mention');
    expect(mark).toHaveTextContent('ERR_5011');
    expect(mark).toHaveAttribute('data-entity-type', 'ERROR_CODE');
  });

  it('labels the highlight for assistive technology, not by colour alone', () => {
    render(<HighlightedText text="saw ERR_5011 today" mentions={[mention(4, 12)]} />);
    expect(screen.getByTestId('entity-mention')).toHaveAttribute('title', 'Error code');
  });
});
