import { z } from 'zod';
import { completeJson, type Llm, type LlmMessage } from '@clausetrace/llm';
import type { GitHubClient, GitHubIssueRef } from '../integrations/github.js';
import { SAME_TICKET, similarity } from './similar.js';

export interface TicketItem {
  text: string;
  owner: string | null;
  segmentIds: string[];
}

export interface TicketContext {
  meetingTitle: string;
  /** YYYY-MM-DD */
  meetingDate: string;
  dashboardUrl: string | null;
  /** The transcript lines the action item cites, in order. */
  lines: Array<{ id: string; speaker: string | null; text: string }>;
  /**
   * Issues this meeting has already filed. GitHub's search index lags a create by
   * minutes, so a near-duplicate asked for in the same meeting would not be found there.
   */
  filedInMeeting?: Array<{ number: number; text: string }>;
}

export interface TicketResult {
  action: 'created' | 'commented' | 'skipped';
  number?: number;
  url?: string;
  reason?: string;
  steps: number;
  /** 'fallback' when no model decided: none configured, it failed, or it ran out of steps. */
  decidedBy: 'llm' | 'fallback';
}

export interface TicketAgent {
  file(item: TicketItem, context: TicketContext): Promise<TicketResult>;
}

/** One tool call per step. The code runs it; the model only chooses. */
const StepSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('search_issues'), query: z.string().min(1).max(200) }),
  z.object({
    action: z.literal('create_issue'),
    title: z.string().min(1).max(200),
    body: z.string().max(4000),
    labels: z.array(z.string()).default([]),
  }),
  z.object({ action: z.literal('comment_issue'), number: z.number().int().positive(), body: z.string().min(1).max(4000) }),
  z.object({ action: z.literal('skip'), reason: z.string().min(1).max(300) }),
]);

const SYSTEM_PROMPT = [
  "You file a meeting's action item in the team's GitHub repository, without duplicating work already tracked.",
  'Each turn, reply with exactly one JSON action:',
  '- {"action":"search_issues","query":"..."}: search the open issues. Always search before creating.',
  '- {"action":"create_issue","title":"...","body":"...","labels":[...]}: a short imperative title; a body of a few',
  "  sentences saying what is to be done and why, from the meeting only. Labels only from the repository's list.",
  '- {"action":"comment_issue","number":N,"body":"..."}: when an open issue you found already covers this item, say what',
  '  the meeting added (owner, deadline, decision). Only for an issue number your search returned.',
  '- {"action":"skip","reason":"..."}: when the item is not work to track (a reminder to think, a social note).',
  'Never invent facts, owners or dates. The meeting reference and quotes are added for you; do not write them.',
].join('\n');

const describeIssues = (q: string, found: GitHubIssueRef[]): string =>
  found.length === 0
    ? `No open issues match "${q}".`
    : `Open issues matching "${q}":\n${found
        .map((i) => `#${i.number} ${i.title}${i.body ? ` — ${i.body.replace(/\s+/g, ' ').slice(0, 160)}` : ''}`)
        .join('\n')}`;

/** What the issue rests on, written by the code so the model cannot misquote it. */
function provenance(item: TicketItem, ctx: TicketContext): string {
  const quotes = ctx.lines.map((l) => `> **${l.speaker ?? 'Someone'}:** ${l.text}`).join('\n');
  return [
    '---',
    `From the meeting **${ctx.meetingTitle}** on ${ctx.meetingDate}${item.owner ? ` · owner: ${item.owner}` : ''}.`,
    quotes,
    ctx.dashboardUrl ? `[Open the meeting in ClauseTrace](${ctx.dashboardUrl})` : '',
    '<sub>Filed by ClauseTrace.</sub>',
  ]
    .filter((s) => s !== '')
    .join('\n\n');
}

export function createTicketAgent(deps: {
  llm: Llm | null;
  github: GitHubClient;
  /** Speaker name → GitHub login. Unknown owners are left unassigned. */
  assignees?: Record<string, string>;
  maxSteps?: number;
}): TicketAgent {
  const maxSteps = deps.maxSteps ?? 4;
  let repoLabels: Promise<string[]> | null = null;
  const labelsOf = () => (repoLabels ??= deps.github.labels().catch(() => []));
  const assigneeOf = (owner: string | null) => (owner && deps.assignees?.[owner] ? [deps.assignees[owner]!] : []);

  async function create(item: TicketItem, ctx: TicketContext, title: string, body: string, labels: string[]) {
    const allowed = new Set(await labelsOf());
    const issue = await deps.github.createIssue({
      title,
      body: `${body.trim()}\n\n${provenance(item, ctx)}`.trim(),
      labels: labels.filter((l) => allowed.has(l)),
      assignees: assigneeOf(item.owner),
    });
    return issue;
  }

  async function comment(item: TicketItem, ctx: TicketContext, number: number, body: string) {
    return deps.github.commentIssue(number, `${body.trim()}\n\n${provenance(item, ctx)}`.trim());
  }

  /** No model, or one that failed: a title search, then a plain issue. Never silently dropped. */
  async function fallback(item: TicketItem, ctx: TicketContext, steps: number): Promise<TicketResult> {
    const found = await deps.github.searchIssues(item.text.split(/\s+/).slice(0, 8).join(' ')).catch(() => []);
    const same = found.find((i) => i.title.trim().toLowerCase() === item.text.trim().toLowerCase());
    if (same) {
      const c = await comment(item, ctx, same.number, 'Raised again in a meeting.');
      return { action: 'commented', number: same.number, url: c.url, steps, decidedBy: 'fallback' };
    }
    const issue = await create(item, ctx, item.text, `Action item agreed in a meeting: ${item.text}`, []);
    return { action: 'created', ...issue, steps, decidedBy: 'fallback' };
  }

  return {
    async file(item, ctx) {
      const filed = ctx.filedInMeeting ?? [];
      // The same work, filed earlier in this meeting: a comment, never a second issue.
      const twin = filed.find((f) => similarity(f.text, item.text) >= SAME_TICKET);
      if (twin !== undefined) {
        const c = await comment(item, ctx, twin.number, 'Raised again later in the same meeting.');
        return { action: 'commented', number: twin.number, url: c.url, steps: 0, decidedBy: 'fallback' };
      }
      if (deps.llm === null) return fallback(item, ctx, 0);

      const labels = await labelsOf();
      const messages: LlmMessage[] = [
        { role: 'system', content: SYSTEM_PROMPT },
        {
          role: 'user',
          content: [
            `Repository: ${deps.github.repo}. Its labels: ${labels.length > 0 ? labels.join(', ') : '(none)'}.`,
            `Meeting: "${ctx.meetingTitle}" on ${ctx.meetingDate}.`,
            `Action item: ${item.text}${item.owner ? ` (owner: ${item.owner})` : ''}`,
            `What was said:\n${ctx.lines.map((l) => `${l.speaker ?? 'Someone'}: ${l.text}`).join('\n') || '(no lines cited)'}`,
            ...(filed.length > 0
              ? [
                  `Already filed earlier in this meeting (comment on one of these if it covers the item):\n${filed
                    .map((f) => `#${f.number} ${f.text}`)
                    .join('\n')}`,
                ]
              : []),
          ].join('\n'),
        },
      ];
      let searched = false;
      const seen = new Set<number>(filed.map((f) => f.number));

      for (let step = 1; step <= maxSteps; step++) {
        let action: z.output<typeof StepSchema>;
        try {
          ({ value: action } = await completeJson(
            deps.llm,
            // A copy: the conversation grows after each call, and a call is a snapshot.
            { tag: 'ticket', maxTokens: 700, messages: [...messages] },
            StepSchema,
          ));
        } catch {
          return fallback(item, ctx, step);
        }
        messages.push({ role: 'assistant', content: JSON.stringify(action) });
        const tell = (content: string) => messages.push({ role: 'user', content });

        if (action.action === 'search_issues') {
          const found = await deps.github.searchIssues(action.query);
          searched = true;
          for (const i of found) seen.add(i.number);
          tell(describeIssues(action.query, found));
        } else if (action.action === 'create_issue') {
          if (!searched) {
            tell('Search for an existing issue first with search_issues, so the team does not get a duplicate.');
            continue;
          }
          const issue = await create(item, ctx, action.title, action.body, action.labels);
          return { action: 'created', ...issue, steps: step, decidedBy: 'llm' };
        } else if (action.action === 'comment_issue') {
          if (!seen.has(action.number)) {
            tell(`Issue #${action.number} was not in your search results. You may only comment on an issue you found.`);
            continue;
          }
          const c = await comment(item, ctx, action.number, action.body);
          return { action: 'commented', number: action.number, url: c.url, steps: step, decidedBy: 'llm' };
        } else {
          return { action: 'skipped', reason: action.reason, steps: step, decidedBy: 'llm' };
        }
      }
      return fallback(item, ctx, maxSteps);
    },
  };
}
