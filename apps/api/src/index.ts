import { createServer as createHttpServer } from 'node:http';
import { consumeAsrHealth, createRedis, publishClosure, publishControl } from '@clausetrace/bus';
import { createServer } from './server.js';
import { createPool } from './db/pool.js';
import { runMigrations } from './db/migrate.js';
import { attachGateway, type Gateway } from './socket/gateway.js';
import { statusForLevel, type MatchHistoricalEvent, type ServerEvent } from '@clausetrace/shared';
import { verifyJwt } from './auth/jwt.js';
import { getIncident } from './db/incidents.js';
import { loadEmbedder } from '@clausetrace/embed';
import { chooseGenerator, loadKeyterms } from '@clausetrace/nlp';
import { search } from './retrieval/search.js';
import { createEnricher } from './pipeline/enrich.js';
import { startClosureConsumer } from './pipeline/closure.js';
import { logRedactions } from './db/entities.js';
import { setIncidentState } from './db/state.js';
import { incidentSnapshot } from './db/snapshot.js';
import { startConsumer, type ConsumerHandle } from './pipeline/consumer.js';
import { startEnrichmentQueue } from './pipeline/queue.js';
import { chooseExtractor, extractorEndpoint } from './pipeline/extractor-factory.js';
import { asrHealthEvent } from './pipeline/asr-health.js';

const port = Number(process.env.PORT ?? 8080);
const pool = createPool();
await runMigrations(pool);

// One ONNX session for the process. Loading it per request would put a multi-second
// initialisation in front of a search with a 2 s p95 budget.
const embedder = await loadEmbedder();

// Regex is the live default: the free tier cannot serve per-segment LLM calls inside
// the latency budget (§2.4), and a degraded extractor that runs beats a better one
// that cannot. The pipeline announces the degradation rather than hiding it.
const nerEndpoint = extractorEndpoint(process.env);
console.log(
  JSON.stringify({
    msg: 'ner configured',
    provider: process.env.NER_PROVIDER ?? 'regex',
    // Printed at startup so the operator can read back where transcript text goes,
    // rather than inferring it from which environment variables they set (§6).
    endpoint: nerEndpoint ?? 'none — nothing leaves this process',
  }),
);

const keyterms = await loadKeyterms();

// Falls back to the deterministic template when no key is configured, so a closed
// incident is documented whether or not a provider is reachable.
const postmortemGenerator = chooseGenerator(process.env);

// A consumer starts on demand — when a client subscribes to an incident, or via
// POST /api/incidents/:id/consume. The Map makes both paths idempotent.
const consumers = new Map<string, ConsumerHandle>();

/**
 * The last match set broadcast per incident, so a reconnecting client gets its
 * context rail back. Not persisted: matches are a view over the corpus at one moment,
 * and a restart should refill the rail on the next query rather than restore context
 * that may no longer hold.
 */
const lastMatches = new Map<string, MatchHistoricalEvent>();

function broadcast(event: ServerEvent): void {
  if (event.type === 'match:historical') lastMatches.set(event.incidentId, event);
  gateway.broadcast(event);
}
const controlRedis = createRedis();
let gateway: Gateway;

function consume(incidentId: string): void {
  if (consumers.has(incidentId)) return;

  // The handover raises the queue's floor, so the room is told that entities are
  // regex-only for the rest of this incident rather than left to notice.
  const extractor = chooseExtractor(process.env, (err: unknown) => {
    console.error(JSON.stringify({ msg: 'ner fell back to regex', incidentId }), err);
    queue.raiseFloor(3);
  });

  const enricher = createEnricher({
    pool,
    incidentId,
    extractor,
    keyterms,
    search: (req) => search({ pool, embedder }, req),
    emit: broadcast,
  });

  // Enrichment runs off the read loop (§2.4): the consumer hands segments over and
  // returns, and the queue decides from its own depth how much work each one gets.
  const queue: ReturnType<typeof startEnrichmentQueue> = startEnrichmentQueue({
    enrich: (segments, policy) => enricher.enrich(segments, policy),
    // Regex is a real reduction in capability, not a healthy state, so the reported
    // level never drops below it (§5.4 level 3).
    floorLevel: extractor.degraded ? 3 : 0,
    onLevel: (level) => {
      broadcast({
        type: 'pipeline:health',
        incidentId,
        seq: `${Date.now()}-0`,
        stage: 'ner',
        status: statusForLevel(level),
        degradeLevel: level,
      });
    },
  });

  consumers.set(
    incidentId,
    startConsumer({
      redis: createRedis(),
      pool,
      incidentId,
      group: 'api',
      consumer: `api-${process.pid}`,
      onEvent: broadcast,
      prepare: (text) => enricher.prepare(text),
      enrich: (event) => queue.enqueue(event),
      onRedactions: (id, redactions) => logRedactions(pool, id, redactions),
    }),
  );
  console.log(JSON.stringify({ msg: 'consumer started', incidentId }));
}

const httpServer = createHttpServer(
  createServer({
    pool,
    onConsume: consume,
    search: (req) => search({ pool, embedder }, req),
    onIncidentOpened: (incidentId, channelId) => {
      consume(incidentId);
      void publishControl(controlRedis, { type: 'join', incidentId, channelId }).catch(
        (err: unknown) => console.error(JSON.stringify({ msg: 'join publish failed' }), err),
      );
    },
    onIncidentClosed: (incidentId, channelId) => {
      void publishControl(controlRedis, { type: 'leave', incidentId, channelId }).catch(
        (err: unknown) => console.error(JSON.stringify({ msg: 'leave publish failed' }), err),
      );
      // Durable: the post-mortem survives an api restart mid-generation, which is
      // what makes "every closed incident is documented" a property rather than a hope.
      void publishClosure(controlRedis, { incidentId }).catch((err: unknown) =>
        console.error(JSON.stringify({ msg: 'closure enqueue failed', incidentId }), err),
      );
    },
  }),
);
const authSecret = process.env.AUTH_JWT_SECRET;
console.log(
  JSON.stringify({
    msg: 'auth configured',
    mode: authSecret === undefined || authSecret === '' ? 'open (development)' : 'jwt',
  }),
);

gateway = attachGateway(httpServer, {
  pool,
  onSubscribe: consume,
  // The socket checks the same claim the http endpoints do. Without a secret every
  // client is permitted, which is the development posture and is announced above.
  authorise: async (incidentId, token) => {
    if (authSecret === undefined || authSecret === '') return true;
    if (token === null) return false;

    const result = verifyJwt(token, authSecret);
    if (!result.ok) return false;

    const incident = await getIncident(pool, incidentId);
    return incident !== null && incident.orgId === result.claims.org;
  },
  // Broadcast rather than reply: the commander who clicked applies the change through
  // the same reducer as everyone else, so there is exactly one path that moves state
  // on a client and it is the authoritative one.
  onSetState: async (req) => {
    const change = await setIncidentState(pool, req.incidentId, req.state, req.actor);
    if (!change.changed) return;
    broadcast({
      type: 'incident:state',
      incidentId: req.incidentId,
      seq: `${Date.now()}-0`,
      state: change.state,
      since: change.since,
      actor: change.actor,
    });
  },
  snapshot: (incidentId) =>
    incidentSnapshot(pool, incidentId, lastMatches.get(incidentId) ?? null),
});

startClosureConsumer({
  redis: createRedis(),
  group: 'closure',
  consumer: `api-${process.pid}`,
  pool,
  embedder,
  generator: postmortemGenerator,
  search: (req) => search({ pool, embedder }, req),
  emit: broadcast,
});

// §5.4 level 4. The worker knows the audio stopped; this is what turns that into
// something the room can see, instead of a transcript that quietly ends.
void (async () => {
  const redis = createRedis();
  for await (const entry of consumeAsrHealth(redis, 'api-asr-health', `api-${process.pid}`, 5000)) {
    broadcast(asrHealthEvent(entry.report, entry.seq));
    console.log(JSON.stringify({ msg: 'asr health', ...entry.report }));
  }
})().catch((err: unknown) =>
  console.error(JSON.stringify({ msg: 'asr health consumer failed' }), err),
);

httpServer.listen(port, () => {
  console.log(JSON.stringify({ msg: 'api listening', port }));
});
