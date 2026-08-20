import { createServer as createHttpServer } from 'node:http';
import { createRedis, publishControl } from '@clausetrace/bus';
import { createServer } from './server.js';
import { createPool } from './db/pool.js';
import { runMigrations } from './db/migrate.js';
import { attachGateway, type Gateway } from './socket/gateway.js';
import { loadEmbedder } from '@clausetrace/embed';
import { search } from './retrieval/search.js';
import { startConsumer, type ConsumerHandle } from './pipeline/consumer.js';

const port = Number(process.env.PORT ?? 8080);
const pool = createPool();
await runMigrations(pool);

// One ONNX session for the process. Loading it per request would put a multi-second
// initialisation in front of a search with a 2 s p95 budget.
const embedder = await loadEmbedder();

// A consumer starts on demand — when a client subscribes to an incident, or via
// POST /api/incidents/:id/consume. The Map makes both paths idempotent.
const consumers = new Map<string, ConsumerHandle>();
const controlRedis = createRedis();
let gateway: Gateway;

function consume(incidentId: string): void {
  if (consumers.has(incidentId)) return;
  consumers.set(
    incidentId,
    startConsumer({
      redis: createRedis(),
      pool,
      incidentId,
      group: 'api',
      consumer: `api-${process.pid}`,
      onEvent: (event) => gateway.broadcast(event),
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
    },
  }),
);
gateway = attachGateway(httpServer, { pool, onSubscribe: consume });

httpServer.listen(port, () => {
  console.log(JSON.stringify({ msg: 'api listening', port }));
});
