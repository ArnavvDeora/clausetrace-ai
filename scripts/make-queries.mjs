// Builds retrieval benchmark queries (§7.3) from the drafted dialogue.
//
// Each drafted line was written from one corpus document, so a run of lines about the
// same incident is a situation description whose relevant document is known. That
// makes this **known-item retrieval**: "given a paraphrase of document D, find D".
//
// That is weaker than what §7.3 ultimately wants — "given a situation, find every
// document that would help" — in one specific way: a run that retrieves a genuinely
// relevant *other* document is scored as a miss. Recall@5 measured this way is
// therefore a lower bound, and the harness and the results document both say so.
//
// What it is not is circular. The situation text is dialogue a model wrote as speech;
// the document is the mined summary. Neither was produced from the other's wording,
// and the entity and lexical arms have to bridge the gap the same way they would on a
// live call.
//
// Usage: node scripts/make-queries.mjs [--limit N] [--force]
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractEntities } from '../packages/extract/dist/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DRAFTS = join(ROOT, 'fixtures', 'benchmark', 'drafts.jsonl');
const OUT = join(ROOT, 'fixtures', 'benchmark', 'queries.jsonl');

const argv = process.argv.slice(2);
const limitIndex = argv.indexOf('--limit');
const limit = limitIndex === -1 ? Infinity : Number(argv[limitIndex + 1] ?? Infinity);
const force = argv.includes('--force');

if (!existsSync(DRAFTS)) {
  console.error('No drafts yet. Run: pnpm draft');
  process.exit(2);
}

/** Enough lines to be a situation rather than a single remark. */
const MIN_LINES = 3;
/** How many lines of the call the query stands in for. */
const MAX_LINES = 6;

const drafts = (await readFile(DRAFTS, 'utf8'))
  .split(/\r?\n/)
  .filter((l) => l.trim() !== '')
  .map((l) => JSON.parse(l));

const byDocument = new Map();
for (const draft of drafts) {
  byDocument.set(draft.sourceUrl, [...(byDocument.get(draft.sourceUrl) ?? []), draft]);
}

/**
 * Deterministic from the url, so the split does not move when the drafts do — and
 * so nobody can decide after seeing a score which pile a query belongs in (§7.7).
 */
function splitFor(url) {
  const digest = createHash('sha256').update(url).digest();
  return digest[0] % 10 < 7 ? 'dev' : 'test';
}

const queries = [];
for (const [sourceUrl, lines] of byDocument) {
  if (queries.length >= limit) break;
  if (lines.length < MIN_LINES) continue;

  const situationText = lines
    .slice(0, MAX_LINES)
    .map((l) => l.text)
    .join(' ');

  // The same entities the live pipeline would have extracted by this point in the
  // call — the query is what the system would actually ask, not an idealised one.
  const entities = [
    ...new Map(
      extractEntities(situationText).map((e) => [
        `${e.type}:${e.canonicalValue}`,
        { type: e.type, canonicalValue: e.canonicalValue },
      ]),
    ).values(),
  ];

  queries.push({
    id: `q-${createHash('sha256').update(sourceUrl).digest('hex').slice(0, 10)}`,
    split: splitFor(sourceUrl),
    situationText,
    entities,
    relevant: [sourceUrl],
    // Recorded on every row, so nobody reads these as human-authored later.
    derivedFrom: 'drafted-dialogue',
  });
}

if (queries.length === 0) {
  console.error(`No document has ${MIN_LINES}+ drafted lines. Run: pnpm draft`);
  process.exit(2);
}

// Hand-written queries are worth more than generated ones and are kept: only the
// derived rows are replaced, so re-running this never costs somebody their evening.
let handWritten = [];
if (existsSync(OUT) && !force) {
  handWritten = (await readFile(OUT, 'utf8'))
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l))
    .filter((q) => q.derivedFrom === undefined);
}

const handWrittenUrls = new Set(handWritten.flatMap((q) => q.relevant));
const merged = [
  ...handWritten,
  // A generated query about a document somebody already wrote one for would be a
  // near-duplicate that quietly doubles that document's weight in the mean.
  ...queries.filter((q) => !q.relevant.some((url) => handWrittenUrls.has(url))),
];

await writeFile(OUT, merged.map((q) => JSON.stringify(q)).join('\n') + '\n', 'utf8');

const dev = merged.filter((q) => q.split === 'dev').length;
console.log(`${merged.length} queries → fixtures/benchmark/queries.jsonl`);
console.log(`  ${handWritten.length} hand-written, ${merged.length - handWritten.length} derived`);
console.log(`  dev ${dev}, test ${merged.length - dev}`);
console.log(`  ${merged.filter((q) => q.entities.length > 0).length} carry at least one entity`);
console.log('\nKnown-item retrieval: each query has exactly one relevant document, so');
console.log('Recall@5 measured here is a lower bound. Report it as one.');
