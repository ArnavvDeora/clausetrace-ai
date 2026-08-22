// The §7.4 post-mortem evaluation: schema-validity rate over every stored document,
// and an LLM-as-judge rubric over five criteria — reported beside its agreement with
// however many humans have rated the same documents.
//
// An unvalidated judge is a number without meaning, so the agreement figure is
// printed even when it is embarrassing, and the judge scores are labelled unvalidated
// until at least ten documents have been rated by a person.
//
// Usage:
//   node scripts/eval-postmortems.mjs             # validity only, no key needed
//   node scripts/eval-postmortems.mjs --judge     # runs the judge (needs GROQ_API_KEY)
//
// Human ratings live in fixtures/benchmark/postmortem-human.jsonl, one per line:
//   {"id":"<incident uuid>","scores":{"accuracy":4,"completeness":5,...}}
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  JUDGE_CRITERIA,
  schemaValidity,
  judgeAgreement,
} from '../packages/eval/dist/index.js';
import { createPool } from '../apps/api/dist/db/pool.js';
import { readPostmortem } from '../apps/api/dist/db/postmortems.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HUMAN = join(ROOT, 'fixtures', 'benchmark', 'postmortem-human.jsonl');
const OUT = join(ROOT, 'fixtures', 'benchmark', 'postmortem-judged.jsonl');

const judging = process.argv.slice(2).includes('--judge');
const MIN_VALIDATION_SAMPLES = 10;

const pool = createPool();
const { rows } = await pool.query('select incident_id, generated_by from postmortems');

if (rows.length === 0) {
  console.error('No post-mortems stored yet. Close an incident: pnpm demo, then close it.');
  await pool.end();
  process.exit(2);
}

const documents = [];
for (const row of rows) {
  const doc = await readPostmortem(pool, row.incident_id);
  if (doc !== null) documents.push({ id: row.incident_id, doc });
}

const validity = schemaValidity(documents.map((d) => d.doc));
const byGenerator = rows.reduce((acc, r) => {
  acc[r.generated_by] = (acc[r.generated_by] ?? 0) + 1;
  return acc;
}, {});

console.log(`\nPost-mortems — ${documents.length} stored\n`);
console.log(`schema validity   ${(validity.rate * 100).toFixed(1)}%  (${validity.valid}/${validity.total})`);
console.log(`written by        ${Object.entries(byGenerator).map(([k, v]) => `${k}: ${v}`).join(', ')}`);

if (validity.rate < 1) {
  // §5.5 guarantees this cannot happen. If it did, the guarantee is what broke.
  console.log(`\n⚠ ${validity.invalid.length} document(s) failed the schema — the §5.5 guarantee`);
  console.log(`  is that this is impossible, so a failure here is a bug rather than a score.`);
}

if (!judging) {
  console.log('\nPass --judge to score them against the rubric (needs GROQ_API_KEY).');
  await pool.end();
  process.exit(0);
}

const key = process.env.GROQ_API_KEY;
if (key === undefined || key === '') {
  console.error('\nGROQ_API_KEY is required to run the judge.');
  await pool.end();
  process.exit(2);
}

const BASE_URL = process.env.GROQ_BASE_URL ?? 'https://api.groq.com/openai/v1';
const MODEL = process.env.GROQ_JUDGE_MODEL ?? 'openai/gpt-oss-120b';
const PACE_MS = 15_000;

const SYSTEM = [
  'You grade incident post-mortems for a research benchmark.',
  'Score each criterion from 1 to 5 using the questions given, and nothing else.',
  'Reply with JSON: {"accuracy":n,"completeness":n,"actionability":n,"clarity":n,"grounding":n}.',
  'Be strict. A document that is merely inoffensive is a 3, not a 5.',
  ...JUDGE_CRITERIA.map((c) => `${c.key}: ${c.question}`),
].join(' ');

const render = (doc) =>
  [
    `Summary: ${doc.summary}`,
    `Symptoms: ${doc.symptoms}`,
    `Root cause: ${doc.rootCause}`,
    `Resolution: ${doc.resolution}`,
    `Timeline: ${doc.timeline.map((t) => `${t.ts} ${t.text}`).join(' | ') || '(none)'}`,
    `Action items: ${doc.actionItems.join('; ') || '(none)'}`,
    `Affected services: ${doc.affectedServices.join(', ') || '(none)'}`,
  ].join('\n');

const judged = [];
console.log('\nJudging…');

for (const { id, doc } of documents) {
  try {
    const res = await fetch(`${BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: MODEL,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: render(doc) },
        ],
      }),
    });
    if (res.status === 429) {
      console.log('Stopped early on quota. Scores so far are written; run again after the reset.');
      break;
    }
    if (!res.ok) throw new Error(`judge failed: ${res.status}`);

    const body = await res.json();
    const scores = JSON.parse(body.choices[0].message.content);
    judged.push({ id, scores });
    console.log(`  ${id.slice(0, 8)}  ${JUDGE_CRITERIA.map((c) => `${c.key[0]}${scores[c.key]}`).join(' ')}`);
  } catch (err) {
    console.error(`  ${id.slice(0, 8)}  FAILED ${String(err)}`);
  }
  await new Promise((r) => setTimeout(r, PACE_MS));
}

await writeFile(OUT, judged.map((j) => JSON.stringify(j)).join('\n') + '\n', 'utf8');

const human = existsSync(HUMAN)
  ? (await readFile(HUMAN, 'utf8'))
      .split(/\r?\n/)
      .filter((l) => l.trim() !== '')
      .map((l) => JSON.parse(l))
  : [];

const agreement = judgeAgreement(judged, human);

console.log(`\nJudge scores → ${OUT}`);
if (agreement.compared === 0) {
  console.log(
    `\n⚠ UNVALIDATED. No document has been rated by a person, so these scores mean nothing yet.`,
  );
  console.log(`  Rate ${MIN_VALIDATION_SAMPLES} of them by hand into fixtures/benchmark/postmortem-human.jsonl.`);
} else {
  console.log(
    `\nAgreement with ${agreement.compared} human-rated document(s):` +
      ` weighted κ ${agreement.kappa.toFixed(3)}, mean difference ${agreement.meanAbsoluteDifference.toFixed(2)}`,
  );
  for (const criterion of JUDGE_CRITERIA) {
    const stat = agreement.byCriterion[criterion.key];
    if (stat) {
      console.log(
        `  ${criterion.label.padEnd(15)} κ ${stat.kappa.toFixed(3)}  Δ ${stat.meanAbsoluteDifference.toFixed(2)}`,
      );
    }
  }
  if (agreement.compared < MIN_VALIDATION_SAMPLES) {
    console.log(
      `\n  Fewer than ${MIN_VALIDATION_SAMPLES} samples — report this as provisional (§7.4).`,
    );
  }
}

await pool.end();
