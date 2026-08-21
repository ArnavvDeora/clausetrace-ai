// Loads fixtures/corpus/*.json into Postgres: documents, embedded chunks, entities,
// then a single IDF refresh over the whole corpus. Idempotent — re-running only
// re-embeds documents whose content hash changed. Requires: pnpm -r build && pnpm models
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readDocs } from '../packages/corpus/dist/index.js';
import { loadEmbedder } from '../packages/embed/dist/index.js';
import { createPool } from '../apps/api/dist/db/pool.js';
import { runMigrations } from '../apps/api/dist/db/migrate.js';
import {
  chunkTexts,
  upsertKnowledgeDoc,
  replaceChunks,
  replaceDocEntities,
  refreshIdf,
} from '../apps/api/dist/db/knowledge.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const docs = await readDocs(join(root, 'fixtures', 'corpus'));

if (docs.length === 0) {
  console.error('fixtures/corpus is empty — run pnpm mine first.');
  process.exit(2);
}

const pool = createPool();
await runMigrations(pool);
const embedder = await loadEmbedder();

let embedded = 0;
let unchanged = 0;

for (const doc of docs) {
  const { id, changed } = await upsertKnowledgeDoc(pool, doc);
  if (!changed) {
    unchanged += 1;
    continue;
  }

  const chunks = [];
  for (const chunk of chunkTexts(doc)) {
    chunks.push({ ...chunk, embedding: await embedder.embed(chunk.text) });
  }
  await replaceChunks(pool, id, chunks);
  await replaceDocEntities(
    pool,
    id,
    [doc.title, doc.symptoms, doc.rootCause, doc.resolution].join(' '),
    doc.entities ?? [],
  );
  embedded += 1;
}

await refreshIdf(pool);
await pool.end();
console.log(JSON.stringify({ docs: docs.length, embedded, unchanged }));
