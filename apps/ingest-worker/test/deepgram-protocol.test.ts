import { describe, it, expect } from 'vitest';
import { parseDeepgramMessage } from '../src/transcribers/deepgram-protocol.js';

const results = (transcript: string, isFinal: boolean, speechFinal: boolean) =>
  JSON.stringify({
    type: 'Results',
    is_final: isFinal,
    speech_final: speechFinal,
    channel: { alternatives: [{ transcript, confidence: 0.98 }] },
  });

describe('parseDeepgramMessage', () => {
  it('parses a Results message', () => {
    const m = parseDeepgramMessage(results('payment-svc is throwing ERR_5011', true, true));
    expect(m).not.toBeNull();
    expect(m!.channel.alternatives[0]!.transcript).toBe('payment-svc is throwing ERR_5011');
    expect(m!.is_final).toBe(true);
    expect(m!.speech_final).toBe(true);
  });

  it('returns null for non-Results messages such as Metadata', () => {
    expect(parseDeepgramMessage(JSON.stringify({ type: 'Metadata', request_id: 'x' }))).toBeNull();
  });

  it('returns null for malformed JSON rather than throwing', () => {
    expect(parseDeepgramMessage('{not json')).toBeNull();
  });

  it('returns null when alternatives are missing', () => {
    expect(
      parseDeepgramMessage(JSON.stringify({ type: 'Results', is_final: true, channel: {} })),
    ).toBeNull();
  });

  it('defaults speech_final to false when absent', () => {
    const m = parseDeepgramMessage(
      JSON.stringify({
        type: 'Results',
        is_final: false,
        channel: { alternatives: [{ transcript: 'partial' }] },
      }),
    );
    expect(m!.speech_final).toBe(false);
  });
});
