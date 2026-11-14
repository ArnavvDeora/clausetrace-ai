import type { Pool } from 'pg';
import type { MeetingNotes, ServerEvent } from '@clausetrace/shared';
import { assembleInput, generateWithFallback, type PostmortemGenerator } from '@clausetrace/nlp';
import { extractEntities } from '@clausetrace/extract';
import { ackClosure, consumeClosure, ensureClosureGroup, type RedisClient } from '@clausetrace/bus';
import type { Llm } from '@clausetrace/llm';
import { getPlaybook } from '@clausetrace/playbooks';
import type { Match, SearchRequest } from '../retrieval/search.js';
import { readSegmentsAfter } from '../db/segments.js';
import { activeEntities } from '../db/entities.js';
import { writeClosure, type ClosureChunk } from '../db/postmortems.js';
import { readNotes } from '../db/notes.js';
import { writeDecisionDocs, writeSummary } from '../db/memory.js';
import { generateSummary } from './summary.js';

const TRANSCRIPT_LIMIT = 2000;

export interface ClosureDeps {
  pool: Pool;
  embedder: { embed(text: string): Promise<Float32Array> };
  generator: PostmortemGenerator;
  /** Writes summaries for meetings that are not incidents; null means template only. */
  llm: Llm | null;
  search: (req: SearchRequest) => Promise<Match[]>;
  emit: (event: ServerEvent) => void;
  onError?: (err: unknown) => void;
}

type MeetingRow = Record<string, unknown>;

export async function runClosure(deps: ClosureDeps, meetingId: string): Promise<void> {
  const meeting = await deps.pool.query(
    `select title, severity, type, created_at, closed_at, mttr_seconds, org_id
       from meetings where id = $1`,
    [meetingId],
  );
  const row = meeting.rows[0] as MeetingRow | undefined;
  if (row === undefined) return;

  const notes = (await readNotes(deps.pool, meetingId))?.notes ?? {};

  if (row.type === 'incident') await writeIncidentClosure(deps, meetingId, row);
  else await writeMeetingSummary(deps, meetingId, row, notes);

  // Every kind of meeting decides things, and a decision is the memory most worth
  // bringing back, so each is written as its own document.
  const decisions: Array<{ text: string; embedding: Float32Array }> = [];
  for (const d of notes.decisions ?? []) {
    decisions.push({ text: d.text, embedding: await deps.embedder.embed(d.text) });
  }
  await writeDecisionDocs(deps.pool, {
    meetingId,
    orgId: row.org_id as string,
    meetingTitle: row.title as string,
    decisions,
  });
}

async function writeMeetingSummary(
  deps: ClosureDeps,
  meetingId: string,
  row: MeetingRow,
  notes: MeetingNotes,
): Promise<void> {
  const playbook = getPlaybook(row.type as string);
  const segments = await readSegmentsAfter(deps.pool, meetingId, null, TRANSCRIPT_LIMIT);
  const { summary, generatedBy } = await generateSummary(deps.llm, {
    title: row.title as string,
    playbook,
    notes,
    transcript: segments.map((s) => `${s.speaker ?? 'Unknown'}: ${s.text}`),
  });

  const entities = extractEntities(summary).map((e) => ({
    type: e.type,
    canonicalValue: e.canonicalValue,
  }));
  await writeSummary(deps.pool, {
    meetingId,
    orgId: row.org_id as string,
    title: row.title as string,
    playbook: playbook.id,
    summary,
    notes,
    generatedBy,
    chunks: [{ kind: 'SUMMARY', text: summary, embedding: await deps.embedder.embed(summary) }],
    entities,
  });
  deps.emit({ type: 'summary:ready', meetingId, seq: `${Date.now()}-0` });
}

async function writeIncidentClosure(
  deps: ClosureDeps,
  meetingId: string,
  row: MeetingRow,
): Promise<void> {
  const segments = await readSegmentsAfter(deps.pool, meetingId, null, TRANSCRIPT_LIMIT);
  const entities = await activeEntities(deps.pool, meetingId);
  const matches = await deps.search({
    situationText: segments.map((s) => s.text).join(' '),
    entities: entities.map((e) => ({ type: e.type, canonicalValue: e.canonicalValue })),
    limit: 5,
    // Only this team's memory, never this meeting's own write-back. DOCUMENT is left out
    // because a policy passage has no resolution to learn from.
    scope: {
      orgId: row.org_id as string,
      excludeMeetingId: meetingId,
      sources: ['MINED_PUBLIC', 'SYNTHETIC', 'AUTHORED', 'MEETING', 'DECISION'],
    },
  });

  const input = assembleInput(
    {
      title: row.title as string,
      severity: row.severity as string,
      createdAt: new Date(row.created_at as string).toISOString(),
      closedAt: new Date((row.closed_at as string | null) ?? Date.now()).toISOString(),
      mttrSeconds: Number(row.mttr_seconds ?? 0),
    },
    segments,
    entities,
    matches.map((m) => ({ title: m.title, resolution: m.resolution })),
  );

  const { postmortem, generatedBy } = await generateWithFallback(deps.generator, input);

  // Embedding happens before the transaction: it is a local model call, not SQL, and
  // holding a transaction open across it would pin a connection for no reason.
  const texts: Array<{ kind: ClosureChunk['kind']; text: string }> = [
    { kind: 'SYMPTOMS', text: postmortem.symptoms },
    { kind: 'ROOT_CAUSE', text: postmortem.rootCause },
    { kind: 'RESOLUTION', text: postmortem.resolution },
  ];
  const chunks: ClosureChunk[] = [];
  for (const chunk of texts) {
    chunks.push({ ...chunk, embedding: await deps.embedder.embed(chunk.text) });
  }

  const identifiers = extractEntities(
    [postmortem.symptoms, postmortem.rootCause, postmortem.resolution].join(' '),
  ).map((e) => ({ type: e.type, canonicalValue: e.canonicalValue }));

  const { postmortemId } = await writeClosure(deps.pool, {
    meetingId,
    orgId: row.org_id as string,
    title: row.title as string,
    postmortem,
    generatedBy,
    chunks,
    entities: identifiers,
  });

  deps.emit({ type: 'postmortem:ready', meetingId, seq: `${Date.now()}-0`, postmortemId });
}

export function startClosureConsumer(
  deps: ClosureDeps & { redis: RedisClient; group: string; consumer: string },
): { stop(): void; done: Promise<void> } {
  let running = true;

  const done = (async () => {
    await ensureClosureGroup(deps.redis, deps.group);

    for await (const entry of consumeClosure(
      deps.redis,
      deps.group,
      deps.consumer,
      200,
      () => running,
    )) {
      try {
        await runClosure(deps, entry.job.meetingId);
        await ackClosure(deps.redis, deps.group, entry.seq);
      } catch (err: unknown) {
        // Deliberately not acked: the job stays pending and is redelivered, which is
        // the guarantee that a closed meeting always ends up documented.
        if (deps.onError) deps.onError(err);
        else {
          console.error(
            JSON.stringify({ msg: 'closure failed', meetingId: entry.job.meetingId }),
            err,
          );
        }
      }
    }

    await deps.redis.quit();
  })().catch((err: unknown) => {
    if (deps.onError) deps.onError(err);
    else console.error(JSON.stringify({ msg: 'closure consumer failed' }), err);
  });

  return {
    stop() {
      running = false;
    },
    done,
  };
}
