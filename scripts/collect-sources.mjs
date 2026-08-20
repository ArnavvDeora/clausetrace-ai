// Rebuilds fixtures/corpus-sources.json from danluu/post-mortems, the most complete
// public index of engineering post-mortems. Every candidate is fetched and checked
// before it lands in the list, because a dead or paywalled URL costs a Groq call
// during mining and produces nothing.
//
// Re-runnable: the index grows over time, and so does the list.
// Usage: node scripts/collect-sources.mjs [--print-rejected]
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const INDEX = 'https://raw.githubusercontent.com/danluu/post-mortems/master/README.md';
const UA = 'clausetrace-corpus-miner (+https://github.com/ArnavvDeora/clausetrace-ai)';
const CONCURRENCY = 10;

/** Not articles: media, aggregators, discussion threads. */
const NOT_AN_ARTICLE =
  /twitter\.com|youtube\.com|youtu\.be|\.pdf($|\?)|news\.ycombinator|reddit\.com|en\.wikipedia\.org|web\.archive\.org\/save|github\.com\//i;

/**
 * Indexes, essays and process write-ups. They are good reading and bad corpus: a
 * document with no symptoms and no resolution cannot be retrieved usefully, and
 * dilutes the IDF of everything that can.
 */
const NOT_AN_INCIDENT = [
  /sreweekly\.com/i,
  /autopsy\.io/i,
  /postmortems\.info/i,
  /availabilitydigest\.com/i,
  /wikitech\.wikimedia\.org\/wiki\/Incident_documentation/i,
  /aws\.amazon\.com\/premiumsupport/i,
  /stackdriver\.com\/?$/i,
  /allegro\.pl\/?$/i,
  /kitchensoap\.com/i,
  /incident-management-at-spotify/i,
  /zero-downtime-postgres-migrations/i,
  /falcon-content-update-remediation-and-guidance-hub/i,
];

/**
 * Real engineering failures, but not software incidents an on-call engineer would
 * recognise. Retrieval is judged against live technical incidents, so a Mars probe
 * or a seventeenth-century shipwreck is noise no matter how instructive.
 */
const NOT_SOFTWARE_OPS = [
  /spectrum\.ieee\.org/i,
  /pri\.org/i,
  /forbes\.com/i,
  /doneyles\.com/i,
  /indyweek\.com/i,
  /bloomberg\.com/i,
];

function isCandidate(url) {
  if (NOT_AN_ARTICLE.test(url)) return false;
  if (NOT_AN_INCIDENT.some((re) => re.test(url))) return false;
  if (NOT_SOFTWARE_OPS.some((re) => re.test(url))) return false;
  return true;
}

/** Crude but sufficient: enough visible prose to be a write-up rather than a stub. */
function visibleTextLength(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim().length;
}

const MIN_VISIBLE_CHARS = 1200;

async function check(url) {
  try {
    const res = await fetch(url, {
      headers: { 'user-agent': UA },
      redirect: 'follow',
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) return { url, ok: false, reason: `http-${res.status}` };
    if (!(res.headers.get('content-type') ?? '').includes('html')) {
      return { url, ok: false, reason: 'not-html' };
    }
    const length = visibleTextLength(await res.text());
    if (length < MIN_VISIBLE_CHARS) return { url, ok: false, reason: `too-thin-${length}` };
    return { url, ok: true };
  } catch (err) {
    return { url, ok: false, reason: `network: ${err.message}` };
  }
}

const res = await fetch(INDEX, { headers: { 'user-agent': UA } });
if (!res.ok) {
  console.error(`could not read the index: ${res.status}`);
  process.exit(1);
}
const markdown = await res.text();

const candidates = [
  ...new Set(
    [...markdown.matchAll(/\[[^\]]+\]\((https?:\/\/[^)\s]+)\)/g)]
      .map((m) => m[1].replace(/[.,)]+$/, ''))
      .filter(isCandidate),
  ),
];
console.log(`${candidates.length} candidates from the index`);

const results = [];
let next = 0;
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    while (next < candidates.length) {
      results.push(await check(candidates[next++]));
    }
  }),
);

const good = results
  .filter((r) => r.ok)
  .map((r) => r.url)
  .sort();
const bad = results.filter((r) => !r.ok);

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
await writeFile(
  join(root, 'fixtures', 'corpus-sources.json'),
  `${JSON.stringify(good, null, 2)}\n`,
  'utf8',
);

console.log(`${good.length} reachable, article-shaped urls written to fixtures/corpus-sources.json`);
console.log(`${bad.length} rejected`);
if (process.argv.includes('--print-rejected')) {
  for (const r of bad) console.log(`  ${r.reason}\t${r.url}`);
}
