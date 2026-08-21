// Scores the extractors against the frozen benchmark (§7.2). The regex baseline is
// always reported beside the LLM, because the comparison is what demonstrates the
// LLM's contribution — a single number would not.
//
// Usage: node scripts/eval-entities.mjs [--split dev|test] [--final]
// Requires: pnpm -r build
import { appendFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  loadSegments,
  bySplit,
  scoreEntities,
  agreementOverOverlap,
  requireFinalForTest,
} from '../packages/eval/dist/index.js';
import { extractEntities } from '../packages/extract/dist/index.js';
import { OpenAiCompatibleEntityExtractor } from '../packages/nlp/dist/index.js';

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

const all = await loadSegments(join(root, 'fixtures', 'benchmark', 'segments.jsonl'));
const segments = bySplit(all, split);

if (segments.length === 0) {
  console.error(`no segments in the ${split} split yet — see docs/benchmark-annotation.md`);
  process.exit(2);
}

/** Gold spans are per (segment, annotator); score against the first annotation of each. */
const seen = new Set();
const gold = segments.filter((s) => (seen.has(s.id) ? false : seen.add(s.id)));

const rows = [];

// Baseline: the regex extractor, scored directly on spans.
rows.push([
  'regex baseline',
  scoreEntities(
    gold.map((s) => ({
      gold: s.entities,
      predicted: extractEntities(s.text).map((e) => ({
        type: e.type,
        start: e.start,
        end: e.end,
        value: e.canonicalValue,
      })),
    })),
  ),
]);

// The LLM extractor, only when a key exists. Its absence is reported, not hidden.
const key = process.env.GROQ_API_KEY;
if (key) {
  const extractor = new OpenAiCompatibleEntityExtractor({ apiKey: key });
  const pairs = [];
  for (const s of gold) {
    const found = await extractor.extract([{ segmentId: s.id, text: s.text }]);
    pairs.push({
      gold: s.entities,
      predicted: found.flatMap((e) =>
        e.mentions.map((m) => ({
          type: e.type,
          start: m.charStart,
          end: m.charEnd,
          value: e.canonicalValue,
        })),
      ),
    });
  }
  rows.push(['groq extractor', scoreEntities(pairs)]);
} else {
  console.error('GROQ_API_KEY not set — reporting the regex baseline only.');
}

console.log(`\nEntity extraction — ${split} split, ${gold.length} segments\n`);
console.log(
  'system'.padEnd(16),
  'type'.padEnd(14),
  'P'.padStart(6),
  'R'.padStart(6),
  'F1'.padStart(6),
);
for (const [name, result] of rows) {
  for (const [type, score] of Object.entries(result.byType)) {
    console.log(
      name.padEnd(16),
      type.padEnd(14),
      score.precision.toFixed(3).padStart(6),
      score.recall.toFixed(3).padStart(6),
      score.f1.toFixed(3).padStart(6),
    );
  }
  console.log(
    name.padEnd(16),
    'MICRO'.padEnd(14),
    result.micro.precision.toFixed(3).padStart(6),
    result.micro.recall.toFixed(3).padStart(6),
    result.micro.f1.toFixed(3).padStart(6),
  );
}

const agreement = agreementOverOverlap(segments);
console.log(
  `\nInter-annotator agreement: κ = ${agreement.kappa.toFixed(3)} over ${agreement.overlapping} doubly-annotated segments` +
    (agreement.annotators.length > 0 ? ` (${agreement.annotators.join(', ')})` : ''),
);

if (split === 'test') {
  await appendFile(
    join(root, 'fixtures', 'benchmark', 'test-runs.log'),
    `${new Date().toISOString()} eval-entities --final\n`,
    'utf8',
  );
  console.log('\nRecorded this run in fixtures/benchmark/test-runs.log (§7.7).');
}
