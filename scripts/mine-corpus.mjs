// Mines the curated source list into fixtures/corpus/. Requires GROQ_API_KEY.
// Imports built artifacts so no transpiler is needed. Requires: pnpm -r build
//
// Usage: node scripts/mine-corpus.mjs [--force] [--limit N]
//
// Mining is incremental. On the free tier the daily token budget will stop a full
// run part way through; that is expected, and the next run resumes where this one
// stopped rather than starting over.
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mineCorpus, GroqStructurer, hasDoc } from '../packages/corpus/dist/index.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const apiKey = process.env.GROQ_API_KEY;

if (!apiKey) {
  console.error('GROQ_API_KEY is not set — nothing to mine.');
  process.exit(2);
}

const flag = (name) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
};

const dir = join(root, 'fixtures', 'corpus');
const all = JSON.parse(await readFile(join(root, 'fixtures', 'corpus-sources.json'), 'utf8'));
const force = process.argv.includes('--force');

// With --limit, count only urls that would actually be mined, so "50 tonight" means
// fifty new documents rather than fifty entries most of which are already done.
const limit = Number(flag('--limit') ?? 0);
let urls = all;
if (limit > 0 && !force) {
  const pending = [];
  for (const url of all) {
    if (!(await hasDoc(dir, url))) pending.push(url);
    if (pending.length === limit) break;
  }
  urls = pending;
}

const started = Date.now();
const result = await mineCorpus({
  urls,
  dir,
  structurer: new GroqStructurer({ apiKey }),
  force,
  // The binding free-tier limit is tokens per minute, not requests: gpt-oss-120b
  // allows about 8k, and a request costs roughly 1.9k, so four a minute is the
  // ceiling. 15 s between them stays under it without collecting rejections.
  minIntervalMs: Number(process.env.CORPUS_MIN_INTERVAL_MS ?? 15000),
  onProgress: (url, outcome) => console.log(`${outcome}\t${url}`),
});

const done = (await Promise.all(all.map((url) => hasDoc(dir, url)))).filter(Boolean).length;

console.log(
  JSON.stringify({
    mined: result.mined,
    skipped: result.skipped,
    failed: result.failed.length,
    corpusSize: done,
    ofTotal: all.length,
    seconds: Math.round((Date.now() - started) / 1000),
  }),
);

for (const f of result.failed) console.error(`FAILED ${f.url}: ${f.error}`);

if (result.stopped === 'rate-limit') {
  console.error(
    `\nStopped early: the provider refused on quota with ${result.remaining} urls left in this run.`,
  );
  console.error(
    `The corpus now holds ${done} of ${all.length} documents. Run this again after the`,
  );
  console.error('limit window resets — already-mined urls are skipped, so it resumes.');
  process.exit(3);
}

if (result.stopped === 'configuration') {
  console.error('\nStopped immediately: the provider rejected the request as misconfigured.');
  console.error('Usually a retired model id. List what the key can reach with:');
  console.error(
    "  curl -s https://api.groq.com/openai/v1/models -H \"Authorization: Bearer $GROQ_API_KEY\" | jq -r '.data[].id'",
  );
  console.error('then set GROQ_MODEL in .env to one of them.');
  process.exit(4);
}
