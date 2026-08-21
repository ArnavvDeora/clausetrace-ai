import { describe, it, expect } from 'vitest';
import { suggestStateFromTranscript } from '../src/index.js';

describe('suggestStateFromTranscript', () => {
  it('suggests MITIGATING when someone says they are rolling back', () => {
    expect(suggestStateFromTranscript("we're rolling back the deploy now")).toMatchObject({
      state: 'MITIGATING',
    });
  });

  it('suggests MITIGATING when the fix is going out', () => {
    expect(suggestStateFromTranscript('deploying the fix to production')).toMatchObject({
      state: 'MITIGATING',
    });
  });

  it('suggests MONITORING when the numbers have recovered', () => {
    expect(
      suggestStateFromTranscript('error rate is back to normal, just watching the graphs'),
    ).toMatchObject({ state: 'MONITORING' });
  });

  it('suggests RESOLVED when someone calls it', () => {
    expect(suggestStateFromTranscript('okay, calling it resolved')).toMatchObject({
      state: 'RESOLVED',
    });
  });

  it('suggests INVESTIGATING when the room is still digging', () => {
    expect(suggestStateFromTranscript('still digging into the logs on pg-primary')).toMatchObject({
      state: 'INVESTIGATING',
    });
  });

  it('carries the phrase that matched, so the commander can judge it', () => {
    // A suggestion without a rationale is an oracle. With one, it is a suggestion.
    expect(suggestStateFromTranscript("we're rolling back the deploy")?.rationale).toContain(
      'rolling back',
    );
  });

  it('matches regardless of case', () => {
    expect(suggestStateFromTranscript('ROLLING BACK NOW')).toMatchObject({ state: 'MITIGATING' });
  });

  it('ignores a hypothetical', () => {
    expect(
      suggestStateFromTranscript('we thought about rolling back but it would take an hour'),
    ).toBeNull();
  });

  it('ignores a question', () => {
    expect(suggestStateFromTranscript('should we roll back?')).toBeNull();
  });

  it('ignores a suggestion someone is only floating', () => {
    expect(suggestStateFromTranscript('maybe we should be rolling back')).toBeNull();
  });

  it('ignores a reference to a past incident', () => {
    expect(suggestStateFromTranscript('the rollback last week is what caused this one')).toBeNull();
  });

  it('returns null for ordinary chatter', () => {
    expect(suggestStateFromTranscript('can everyone hear me okay')).toBeNull();
  });

  it('returns null for an empty segment', () => {
    expect(suggestStateFromTranscript('')).toBeNull();
  });

  it('prefers the later stage when a segment could match two', () => {
    // "deployed the fix and error rates are back to normal" is a room that has already
    // mitigated and is now watching. Suggesting MITIGATING would be behind the room.
    expect(
      suggestStateFromTranscript('deployed the fix, error rate is back to normal'),
    ).toMatchObject({ state: 'MONITORING' });
  });
});
