// The §7.3 ablation. Each configuration runs through the shipped search(), so what is
// measured is what ships — no evaluation-only retrieval path exists to drift from it.
//
// Usage: node scripts/eval-retrieval.mjs [--split dev|test] [--final]
// Requires: pnpm -r build && pnpm models && pnpm db:up && pnpm seed:corpus
import { appendFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  loadQueries,
  bySplit,
  summariseRetrieval,
  requireFinalForTest,
} from '../packages/eval/dist/index.js';
import { loadEmbedder } from '../packages/embed/dist/index.js';
import { createPool } from '../apps/api/dist/db/pool.js';
import { search } from '../apps/api/dist/retrieval/search.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const splitIndex = argv.indexOf('--split');
const split = splitIndex === -1 ? 'dev' : (argv[splitIndex + 1] ?? 'dev');

// A refusal is a decision, not a crash: print the reason, skip the stack.
try {
  requireFinalForTest(split, argv);
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(2);
}

const queries = bySplit(
  await loadQueries(join(root, 'fixtures', 'benchmark', 'queries.jsonl')),
  split,
);
if (queries.length === 0) {
  console.error(`no queries in the ${split} split yet — see docs/benchmark-annotation.md`);
  process.exit(2);
}

const CONFIGURATIONS = [
  ['vector only', { entity: false, lexical: false, semantic: true }],
  ['lexical only', { entity: false, lexical: true, semantic: false }],
  ['entity only', { entity: true, lexical: false, semantic: false }],
  ['full hybrid', { entity: true, lexical: true, semantic: true }],
];

const pool = createPool();
const embedder = await loadEmbedder();
/**
 * Recall@5 saturates on this benchmark — three of four configurations score 1.000 —
 * so it is reported across several k. A metric that cannot separate the arms is not
 * evidence that they are equal; it is evidence the cut-off is too generous.
 */
const KS = [1, 3, 5];
const K = Math.max(...KS);

console.log(`\nRetrieval ablation — ${split} split, ${queries.length} queries\n`);
console.log(
  'configuration'.padEnd(16),
  ...KS.map((k) => `R@${k}`.padStart(7)),
  'MRR'.padStart(8),
  'p95 ms'.padStart(8),
  '  arm p95 e/l/s',
);

/** Nearest-rank, as everywhere else in this repo. */
const percentile = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] ?? 0;
};

for (const [name, config] of CONFIGURATIONS) {
  const results = [];
  const latencies = [];
  const arms = { entity: [], lexical: [], semantic: [] };

  for (const query of queries) {
    const started = Date.now();
    const matches = await search(
      {
        pool,
        embedder,
        config,
        // Attributes the stage total across the three arms, which one number for the
        // whole stage cannot do.
        onArmTimings: (t) => {
          arms.entity.push(t.entity);
          arms.lexical.push(t.lexical);
          arms.semantic.push(t.semantic);
        },
      },
      { situationText: query.situationText, entities: query.entities, limit: K },
    );
    latencies.push(Date.now() - started);
    results.push({ ranked: matches.map((m) => m.sourceUrl ?? ''), relevant: query.relevant });
  }

  const recalls = KS.map((k) => summariseRetrieval(results, k).recallAtK);
  const summary = summariseRetrieval(results, K);

  console.log(
    name.padEnd(16),
    ...recalls.map((r) => r.toFixed(3).padStart(7)),
    summary.mrr.toFixed(3).padStart(8),
    String(percentile(latencies, 95)).padStart(8),
    `  ${percentile(arms.entity, 95)}/${percentile(arms.lexical, 95)}/${percentile(arms.semantic, 95)}`,
  );
}

await pool.end();

if (split === 'test') {
  await appendFile(
    join(root, 'fixtures', 'benchmark', 'test-runs.log'),
    `${new Date().toISOString()} eval-retrieval --final\n`,
    'utf8',
  );
  console.log('\nRecorded this run in fixtures/benchmark/test-runs.log (§7.7).');
}
