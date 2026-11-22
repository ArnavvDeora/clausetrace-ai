import { describe, it, expect } from 'vitest';
import { posOfSpan, tagMentions, tagText } from '../src/pos.js';

const LINE = 'We are seeing ERR_5011 spiking across payment-svc, so delete the logs after 7 days.';
const span = (value: string, text = LINE): { charStart: number; charEnd: number } => {
  const at = text.indexOf(value);
  return { charStart: at, charEnd: at + value.length };
};

describe('tagText', () => {
  it('tags every token and keeps its place in the line', () => {
    const tokens = tagText('We are seeing errors');
    expect(tokens.map((t) => [t.text, t.pos])).toEqual([
      ['We', 'PRP'],
      ['are', 'VBP'],
      ['seeing', 'VBG'],
      ['errors', 'NNS'],
    ]);
    expect(tokens[2]).toMatchObject({ start: 7, end: 13 });
  });

  it('returns nothing for an empty line', () => {
    expect(tagText('   ')).toEqual([]);
  });
});

describe('posOfSpan', () => {
  const tokens = tagText(LINE);
  const of = (value: string): string | null => {
    const s = span(value);
    return posOfSpan(tokens, s.charStart, s.charEnd);
  };

  it('calls an identifier a proper noun when any piece of it is one', () => {
    expect(of('ERR_5011')).toBe('NNP');
    expect(of('payment-svc')).toBe('NNP');
  });

  it('tags a quantity by its head word', () => {
    expect(of('7 days')).toBe('NNS');
    expect(of('7')).toBe('CD');
  });

  it('tags the same word by how the sentence uses it', () => {
    const verb = 'We need to delete the logs.';
    const noun = 'The delete failed on payment-svc.';
    const at = (text: string): string | null => {
      const s = span('delete', text);
      return posOfSpan(tagText(text), s.charStart, s.charEnd);
    };
    expect(at(verb)).toBe('VB');
    expect(at(noun)).toBe('NN');
    expect(of('logs')).toBe('NNS');
  });

  it('has nothing to say about punctuation alone, or about a span with no token', () => {
    expect(of(',')).toBeNull();
    expect(posOfSpan(tokens, 500, 510)).toBeNull();
  });
});

describe('tagMentions', () => {
  it('adds a tag to each mention from the line it was said on', () => {
    const mentions = [
      { segmentId: 's1', ...span('ERR_5011') },
      { segmentId: 's1', ...span('7') },
    ];
    const tagged = tagMentions(mentions, (id) => (id === 's1' ? LINE : undefined));
    expect(tagged.map((m) => m.pos)).toEqual(['NNP', 'CD']);
    // Everything else about the mention is kept as it was.
    expect(tagged[0]).toMatchObject(mentions[0]!);
  });

  it('leaves a mention untagged when its line is not known', () => {
    const [m] = tagMentions([{ segmentId: 'gone', charStart: 0, charEnd: 3 }], () => undefined);
    expect(m).not.toHaveProperty('pos');
  });
});
