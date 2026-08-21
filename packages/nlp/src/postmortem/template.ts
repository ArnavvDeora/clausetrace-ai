import type { Postmortem, PostmortemGenerator, PostmortemInput } from './types.js';

/** Enough opening turns to describe what was seen, before anyone started diagnosing. */
const OPENING_TURNS = 3;
const CLOSING_TURNS = 3;

function turns(input: PostmortemInput, from: 'start' | 'end', count: number): string {
  const lines = input.transcript.map((t) => t.text.trim()).filter((t) => t !== '');
  const slice = from === 'start' ? lines.slice(0, count) : lines.slice(-count);
  return slice.join(' ');
}

/**
 * Deterministic, and never absent. It is less eloquent than a model and it says so —
 * the guarantee this exists to keep is that a closed incident always has a retrievable
 * document, including when a provider is down or unaffordable.
 */
export class TemplateGenerator implements PostmortemGenerator {
  readonly name = 'template_fallback';

  async generate(input: PostmortemInput): Promise<Postmortem> {
    const services = input.entities
      .filter((e) => e.type === 'SERVICE_NAME')
      .map((e) => e.canonicalValue);
    const identifiers = input.entities
      .filter((e) => e.type !== 'SERVICE_NAME')
      .map((e) => e.canonicalValue);

    const minutes = Math.max(1, Math.round(input.mttrSeconds / 60));
    const opening = turns(input, 'start', OPENING_TURNS);
    const closing = turns(input, 'end', CLOSING_TURNS);

    const summary = [
      `${input.severity} incident "${input.title}" ran for about ${minutes} minute(s).`,
      services.length > 0 ? `Services named: ${services.join(', ')}.` : '',
      identifiers.length > 0 ? `Identifiers seen: ${identifiers.join(', ')}.` : '',
      input.matches.length > 0
        ? `Similar prior incidents: ${input.matches.map((m) => m.title).join('; ')}.`
        : '',
      'Assembled from the transcript without a language model.',
    ]
      .filter((part) => part !== '')
      .join(' ');

    return {
      summary,
      symptoms:
        opening === ''
          ? `No transcript was captured for ${input.title}.`
          : `Reported at the start of the call: ${opening}`,
      rootCause:
        identifiers.length > 0
          ? `Not stated in the transcript. Identifiers under discussion: ${identifiers.join(', ')}.`
          : 'Not stated in the transcript.',
      resolution:
        closing === ''
          ? 'No resolution was recorded on the call.'
          : `Recorded at the end of the call: ${closing}`,
      timeline: input.transcript.map((t) => ({
        ts: '',
        text: t.speaker === null ? t.text : `${t.speaker}: ${t.text}`,
      })),
      actionItems:
        input.matches.length > 0
          ? [`Compare with the prior incident "${input.matches[0]?.title ?? ''}".`]
          : [],
      affectedServices: services,
    };
  }
}
