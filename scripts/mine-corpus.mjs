// Mines the curated source list into fixtures/corpus/. Requires GROQ_API_KEY.
// Imports built artifacts so no transpiler is needed. Requires: pnpm -r build
// Usage: node scripts/mine-corpus.mjs [--force]
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mineCorpus, GroqStructurer } from '../packages/corpus/dist/index.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const apiKey = process.env.GROQ_API_KEY;

if (!apiKey) {
  console.error('GROQ_API_KEY is not set — nothing to mine.');
  process.exit(2);
}

const urls = JSON.parse(await readFile(join(root, 'fixtures', 'corpus-sources.json'), 'utf8'));

const result = await mineCorpus({
  urls,
  dir: join(root, 'fixtures', 'corpus'),
  structurer: new GroqStructurer({ apiKey }),
  force: process.argv.includes('--force'),
  onProgress: (url, outcome) => console.log(`${outcome}\t${url}`),
});

console.log(
  JSON.stringify({ mined: result.mined, skipped: result.skipped, failed: result.failed.length }),
);
for (const f of result.failed) console.error(`FAILED ${f.url}: ${f.error}`);
