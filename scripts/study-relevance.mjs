// Registers which documents count as the relevant prior incident for each scenario,
// before anybody runs. Deciding this afterwards would let "relevant" become whatever
// participants happened to click, which is the single easiest way to fake this result.
//
// Usage: node scripts/study-relevance.mjs
import { createPool } from '../apps/api/dist/db/pool.js';

/**
 * Chosen by reading the corpus, not by watching a pilot. Each scenario's failure is
 * described in the recorded call; these are the documents that describe the same
 * failure.
 */
const RELEVANCE = {
  A: [
    'https://incident.io/blog/clouds-caches-and-connection-conundrums',
    'https://incident.io/blog/database-performance',
    'https://github.blog/news-insights/company-news/february-service-disruptions-post-incident-analysis/',
  ],
  B: [
    'https://blog.cloudflare.com/1-1-1-1-lookup-failures-on-october-4th-2023/',
    'https://github.blog/news-insights/the-library/dns-outage-post-mortem/',
    'https://status.cloud.google.com/incident/cloud-networking/19009',
  ],
};

const pool = createPool();
let registered = 0;
let missing = 0;

for (const [scenario, urls] of Object.entries(RELEVANCE)) {
  for (const url of urls) {
    const { rows } = await pool.query('select 1 from knowledge_docs where source_url = $1', [url]);
    if (rows.length === 0) {
      // A relevance entry for a document nobody can find would make the scenario
      // unwinnable and the censoring meaningless.
      console.warn(`MISSING  ${scenario}  ${url}`);
      missing += 1;
      continue;
    }
    await pool.query(
      'insert into study_relevance (scenario, source_url) values ($1, $2) on conflict do nothing',
      [scenario, url],
    );
    registered += 1;
  }
}

console.log(`\nregistered ${registered} relevant document(s)`);
if (missing > 0) {
  console.error(`${missing} are not in the corpus — mine more, or pick different documents.`);
  console.error('A scenario whose answer is absent cannot be found by either condition.');
  process.exit(1);
}

await pool.end();
