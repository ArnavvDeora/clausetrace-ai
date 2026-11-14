import { z } from 'zod';
import { completeJson, type Llm } from '@clausetrace/llm';
import type { DocSource, Match, SearchRequest } from './retrieval/search.js';

export const NOTHING_FOUND = "I couldn't find anything in your team's memory about that.";

export interface Citation {
  n: number;
  docId: string;
  title: string;
  source: DocSource;
  date: string;
  meetingId: string | null;
}

export interface Answer {
  answer: string;
  citations: Citation[];
  /** 'retrieval' when the answer is the memories themselves, with no model in between. */
  answeredBy: 'llm' | 'retrieval';
}

const AnswerSchema = z.object({ answer: z.string().min(1), cited: z.array(z.number().int()) });

/** A question may be about anything the team has lived through, or anyone else has. */
const SOURCES: DocSource[] = ['MEETING', 'DECISION', 'DOCUMENT', 'MINED_PUBLIC', 'SYNTHETIC', 'AUTHORED'];

const citation = (m: Match, n: number): Citation => ({
  n,
  docId: m.docId,
  title: m.title,
  source: m.source,
  date: m.createdAt.slice(0, 10),
  meetingId: m.meetingId,
});

/** What memory holds, said plainly, when there is no model to phrase an answer. */
function listing(matches: Match[]): Answer {
  return {
    answer: `Closest in your team's memory: ${matches.map((m, i) => `[${i + 1}] ${m.title}`).join('; ')}.`,
    citations: matches.map((m, i) => citation(m, i + 1)),
    answeredBy: 'retrieval',
  };
}

export async function answerQuestion(
  deps: { llm: Llm | null; search: (req: SearchRequest) => Promise<Match[]> },
  q: { orgId: string; question: string; excludeMeetingId?: string },
): Promise<Answer> {
  const matches = await deps.search({
    situationText: q.question,
    entities: [],
    limit: 5,
    scope: {
      orgId: q.orgId,
      ...(q.excludeMeetingId ? { excludeMeetingId: q.excludeMeetingId } : {}),
      sources: SOURCES,
    },
  });
  // Nothing found is said as such: a model given no sources would answer from its
  // own training, which is exactly the confident guess this exists to avoid.
  if (matches.length === 0) return { answer: NOTHING_FOUND, citations: [], answeredBy: 'retrieval' };
  if (deps.llm === null) return listing(matches);

  // The context is sent as well as the outcome: a question asking why can only be
  // answered from memory if the reasons memory holds are in front of the model.
  const sources = matches
    .map((m, i) =>
      [
        `[${i + 1}] ${m.title} (${m.createdAt.slice(0, 10)})`,
        m.context ? `context: ${m.context}` : '',
        m.resolution ? `outcome: ${m.resolution}` : '',
        m.rootCause ? `cause: ${m.rootCause}` : '',
      ]
        .filter(Boolean)
        .join('\n    '),
    )
    .join('\n');
  try {
    const { value } = await completeJson(
      deps.llm,
      {
        tag: 'ask',
        maxTokens: 400,
        messages: [
          {
            role: 'system',
            content: [
              "You answer a team's question from its own meeting memory.",
              'Use only the numbered sources. Cite them inline as [n]. If they do not answer the question, say so plainly.',
              'Never add reasons, benefits or details of your own: if the sources do not say why, say that they do not.',
              'Reply with JSON: {"answer", "cited": [n, ...]}. Two or three sentences.',
            ].join(' '),
          },
          { role: 'user', content: `Question: ${q.question}\n\nSources:\n${sources}` },
        ],
      },
      AnswerSchema,
    );
    // A citation the model invented is dropped: every [n] shown must point at a source.
    const citations = [...new Set(value.cited)]
      .filter((n) => n >= 1 && n <= matches.length)
      .map((n) => citation(matches[n - 1]!, n));
    return { answer: value.answer, citations, answeredBy: 'llm' };
  } catch {
    return listing(matches);
  }
}
