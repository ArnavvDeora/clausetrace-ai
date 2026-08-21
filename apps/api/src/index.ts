import { createServer as createHttpServer } from 'node:http';
import { createRedis, publishClosure, publishControl } from '@clausetrace/bus';
import { createServer } from './server.js';
import { createPool } from './db/pool.js';
import { runMigrations } from './db/migrate.js';
import { attachGateway, type Gateway } from './socket/gateway.js';
import { loadEmbedder } from '@clausetrace/embed';
import {
  GroqEntityExtractor,
  RegexEntityExtractor,
  chooseGenerator,
  loadKeyterms,
  type EntityExtractor,
} from '@clausetrace/nlp';
import { search } from './retrieval/search.js';
import { createEnricher } from './pipeline/enrich.js';
import { startClosureConsumer } from './pipeline/closure.js';
import { logRedactions } from './db/entities.js';
import { startConsumer, type ConsumerHandle } from './pipeline/consumer.js';

const port = Number(process.env.PORT ?? 8080);
const pool = createPool();
await runMigrations(pool);

// One ONNX session for the process. Loading it per request would put a multi-second
// initialisation in front of a search with a 2 s p95 budget.
const embedder = await loadEmbedder();

// Regex is the live default: the free tier cannot serve per-segment LLM calls inside
// the latency budget (§2.4), and a degraded extractor that runs beats a better one
// that cannot. The pipeline announces the degradation rather than hiding it.
const nerKey = process.env.GROQ_API_KEY;
const extractor: EntityExtractor =
  process.env.NER_PROVIDER === 'groq' && nerKey !== undefined && nerKey !== ''
    ? new GroqEntityExtractor({ apiKey: nerKey })
    : new RegexEntityExtractor();

const keyterms = await loadKeyterms();

// Falls back to the deterministic template when no key is configured, so a closed
// incident is documented whether or not a provider is reachable.
const postmortemGenerator = chooseGenerator(process.env);

// A consumer starts on demand — when a client subscribes to an incident, or via
// POST /api/incidents/:id/consume. The Map makes both paths idempotent.
const consumers = new Map<string, ConsumerHandle>();
const controlRedis = createRedis();
let gateway: Gateway;

function consume(incidentId: string): void {
  if (consumers.has(incidentId)) return;

  const enricher = createEnricher({
    pool,
    incidentId,
    extractor,
    keyterms,
    search: (req) => search({ pool, embedder }, req),
    emit: (event) => gateway.broadcast(event),
  });

  consumers.set(
    incidentId,
    startConsumer({
      redis: createRedis(),
      pool,
      incidentId,
      group: 'api',
      consumer: `api-${process.pid}`,
      onEvent: (event) => gateway.broadcast(event),
      prepare: (text) => enricher.prepare(text),
      enrich: (event) => enricher.enrich(event),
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
gateway = attachGateway(httpServer, { pool, onSubscribe: consume });

startClosureConsumer({
  redis: createRedis(),
  group: 'closure',
  consumer: `api-${process.pid}`,
  pool,
  embedder,
  generator: postmortemGenerator,
  search: (req) => search({ pool, embedder }, req),
  emit: (event) => gateway.broadcast(event),
});

httpServer.listen(port, () => {
  console.log(JSON.stringify({ msg: 'api listening', port }));
});
