import type { Pool } from 'pg';
import type { ServerEvent } from '@clausetrace/shared';
import { assembleInput, generateWithFallback, type PostmortemGenerator } from '@clausetrace/nlp';
import { extractEntities } from '@clausetrace/extract';
import { ackClosure, consumeClosure, ensureClosureGroup, type RedisClient } from '@clausetrace/bus';
import type { Match, SearchRequest } from '../retrieval/search.js';
import { readSegmentsAfter } from '../db/segments.js';
import { activeEntities } from '../db/entities.js';
import { writeClosure, type ClosureChunk } from '../db/postmortems.js';

const TRANSCRIPT_LIMIT = 2000;

export interface ClosureDeps {
  pool: Pool;
  embedder: { embed(text: string): Promise<Float32Array> };
  generator: PostmortemGenerator;
  search: (req: SearchRequest) => Promise<Match[]>;
  emit: (event: ServerEvent) => void;
  onError?: (err: unknown) => void;
}

export async function runClosure(deps: ClosureDeps, incidentId: string): Promise<void> {
  const incident = await deps.pool.query(
    `select title, severity, created_at, closed_at, mttr_seconds, org_id
       from incidents where id = $1`,
    [incidentId],
  );
  const row = incident.rows[0];
  if (row === undefined) return;

  const segments = await readSegmentsAfter(deps.pool, incidentId, null, TRANSCRIPT_LIMIT);
  const entities = await activeEntities(deps.pool, incidentId);
  const matches = await deps.search({
    situationText: segments.map((s) => s.text).join(' '),
    entities: entities.map((e) => ({ type: e.type, canonicalValue: e.canonicalValue })),
    limit: 5,
  });

  const input = assembleInput(
    {
      title: row.title as string,
      severity: row.severity as string,
      createdAt: new Date(row.created_at).toISOString(),
      closedAt: new Date(row.closed_at ?? Date.now()).toISOString(),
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
    incidentId,
    orgId: row.org_id as string,
    title: row.title as string,
    postmortem,
    generatedBy,
    chunks,
    entities: identifiers,
  });

  deps.emit({ type: 'postmortem:ready', incidentId, seq: `${Date.now()}-0`, postmortemId });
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
        await runClosure(deps, entry.job.incidentId);
        await ackClosure(deps.redis, deps.group, entry.seq);
      } catch (err: unknown) {
        // Deliberately not acked: the job stays pending and is redelivered, which is
        // the guarantee that a closed incident always ends up documented.
        if (deps.onError) deps.onError(err);
        else {
          console.error(
            JSON.stringify({ msg: 'closure failed', incidentId: entry.job.incidentId }),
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
