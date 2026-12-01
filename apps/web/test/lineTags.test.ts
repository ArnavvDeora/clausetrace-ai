import { describe, it, expect } from 'vitest';
import { groupSegments, showTime, tagLine, type LineTag } from '../src/lineTags.js';

const tag = (text: string): LineTag => tagLine(text);

describe('tagLine', () => {
  const CASES: Array<[string, LineTag]> = [
    ['Should we also put Redis in front of it?', 'question'],
    ['Do we have an index on user_id?', 'question'],
    ['do we use GitHub Actions to deploy', 'question'],
    ["Let's decide: access tokens expire in one hour", 'decision'],
    ["Yeah, let's do both. Index first, then the Redis cache.", 'decision'],
    ["We stay on Postgres. That's final.", 'decision'],
    ["I'll do the refresh token flow by Friday.", 'action'],
    ['Kabir, can you fix that this week?', 'action'],
    ['Yep, will do.', 'action'],
    ['users get logged out, it is a bug', 'issue'],
    ['the checkout is really slow', 'issue'],
    ['the webhook keeps failing with a 502', 'issue'],
    ['just add an index on user_id', 'fix'],
    ['I can bump the proxy timeout to sixty seconds', 'fix'],
    ['Cache the cart for a minute.', 'fix'],
    ['Okay, hi, can everyone hear me', 'info'],
    ['Thanks, everyone.', 'info'],
    ['Can you see my screen?', 'question'],
    ['Can you hear me?', 'question'],
    ["I'll be honest, great demo", 'info'],
    ['Kabir, can you fix that by Friday?', 'action'],
    ["Let's do a quick intro", 'info'],
    ['We stay late on Fridays', 'info'],
    ["Let's do both, index first", 'decision'],
    ['We stay on Postgres', 'decision'],
    ['scroll down a bit', 'info'],
    ['let me break it down', 'info'],
    ['checkout is down', 'issue'],
    ['The cache is stale and errors crashing', 'issue'],
  ];
  for (const [text, expected] of CASES) {
    it(`${expected}: ${text}`, () => expect(tag(text)).toBe(expected));
  }

  it('a deferral is not a decision', () => {
    expect(tag("Hmm, I'm not sure yet. Let's decide that next time.")).not.toBe('decision');
  });

  it('is case-insensitive', () => {
    expect(tag("LET'S DECIDE: SHIP IT")).toBe('decision');
  });
});

const seg = (id: string, speaker: string | null, ts: string, isFinal = true) => ({
  segmentId: id,
  speaker,
  ts,
  isFinal,
  text: id,
});
const at = (s: number): string => new Date(Date.UTC(2026, 11, 1, 10, 0, s)).toISOString();

describe('groupSegments', () => {
  it('merges consecutive final lines from one speaker within 5 seconds', () => {
    const groups = groupSegments([
      seg('a', 'Riya', at(0)),
      seg('b', 'Riya', at(4)),
      seg('c', 'Riya', at(8)),
    ]);
    expect(groups.map((g) => g.lines.map((l) => l.segmentId))).toEqual([['a', 'b', 'c']]);
  });

  it('starts a new card when the gap passes 5 seconds', () => {
    const groups = groupSegments([seg('a', 'Riya', at(0)), seg('b', 'Riya', at(6))]);
    expect(groups).toHaveLength(2);
  });

  it('starts a new card when the speaker changes', () => {
    const groups = groupSegments([seg('a', 'Riya', at(0)), seg('b', 'Kabir', at(1))]);
    expect(groups).toHaveLength(2);
  });

  it('never merges an interim line', () => {
    const groups = groupSegments([seg('a', 'Riya', at(0)), seg('b', 'Riya', at(1), false)]);
    expect(groups).toHaveLength(2);
  });

  it('treats a missing speaker as one speaker', () => {
    expect(groupSegments([seg('a', null, at(0)), seg('b', null, at(2))])).toHaveLength(1);
  });
});

describe('showTime', () => {
  it('shows the first card and then only when the time moves by more than a minute', () => {
    const groups = groupSegments([
      seg('a', 'A', at(0)),
      seg('b', 'B', at(20)),
      seg('c', 'A', at(61)),
      seg('d', 'B', at(130)),
    ]);
    expect(showTime(groups)).toEqual([true, false, true, true]);
  });
});
