// Re-extracts technical identifiers for corpus documents that were mined before the
// extractor took them from the full article rather than from the summary.
//
// This needs **no LLM and no quota**. Identifiers were always produced by the regex
// extractor; the only thing `pnpm mine --force` spends tokens on is regenerating a
// summary that is already fine. So this re-fetches each article, re-runs the regex,
// and writes the identifiers back — leaving every other field untouched.
//
// Usage:
//   node scripts/backfill-identifiers.mjs            # only documents with none
//   node scripts/backfill-identifiers.mjs --all      # every document
//   node scripts/backfill-identifiers.mjs --limit 20
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readdir } from 'node:fs/promises';
import { fetchArticle } from '../packages/corpus/dist/index.js';
import { extractEntities } from '../packages/extract/dist/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CORPUS = join(ROOT, 'fixtures', 'corpus');

const argv = process.argv.slice(2);
const all = argv.includes('--all');
const limitIndex = argv.indexOf('--limit');
const limit = limitIndex === -1 ? Infinity : Number(argv[limitIndex + 1] ?? Infinity);

/** One noisy page must not bloat the corpus or flatten IDF with its own junk. */
const MAX_ENTITIES_PER_DOC = 60;
/** Politeness to the sites we are re-reading, and nothing here is in a hurry. */
const PACE_MS = 400;

function identifiersIn(text) {
  const seen = new Set();
  const found = [];
  for (const entity of extractEntities(text)) {
    const key = `${entity.type}:${entity.canonicalValue}`;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push({ type: entity.type, canonicalValue: entity.canonicalValue });
    if (found.length === MAX_ENTITIES_PER_DOC) break;
  }
  return found;
}

const files = (await readdir(CORPUS)).filter((f) => f.endsWith('.json')).sort();

let considered = 0;
let updated = 0;
let added = 0;
let failed = 0;

for (const file of files) {
  if (considered >= limit) break;

  const path = join(CORPUS, file);
  const doc = JSON.parse(await readFile(path, 'utf8'));
  const existing = doc.entities?.length ?? 0;

  if (!all && existing > 0) continue;
  considered += 1;

  try {
    const article = await fetchArticle(doc.sourceUrl);
    const identifiers = identifiersIn(article.text);

    if (identifiers.length === existing) {
      console.log(`unchanged\t${existing}\t${doc.sourceUrl.slice(0, 68)}`);
    } else {
      // Only the identifiers change. The summary, root cause and resolution are the
      // expensive fields and they are already good — rewriting them is what makes a
      // re-mine cost quota it does not need to spend.
      await writeFile(path, `${JSON.stringify({ ...doc, entities: identifiers }, null, 2)}\n`, 'utf8');
      added += identifiers.length - existing;
      updated += 1;
      console.log(`updated  \t${existing} → ${identifiers.length}\t${doc.sourceUrl.slice(0, 60)}`);
    }
  } catch (err) {
    // A dead link or a page that no longer parses is expected across a corpus this
    // old; it costs one document's identifiers, not the run.
    failed += 1;
    console.error(`failed   \t${doc.sourceUrl.slice(0, 68)}: ${String(err).slice(0, 80)}`);
  }

  await new Promise((r) => setTimeout(r, PACE_MS));
}

console.log(
  `\n${considered} document(s) considered, ${updated} updated, ${added} identifiers added, ${failed} failed.`,
);
console.log('No LLM was called. Next: pnpm seed:corpus && pnpm eval:retrieval');
