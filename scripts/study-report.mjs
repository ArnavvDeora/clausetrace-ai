// The §7.6 analysis, run against the event log. Every figure in the write-up comes
// from here, so none of them is computed by hand or typed from a spreadsheet.
//
// Usage: pnpm study:report [--export]
//   --export writes fixtures/study/sessions.json so the analysis can be re-run
//            against the same data after the database is gone.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareConditions } from '../packages/eval/dist/index.js';
import { createPool } from '../apps/api/dist/db/pool.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EXPORT_DIR = join(ROOT, 'fixtures', 'study');

/** Registered in advance (§7.6): a participant who never found it counts at the cap. */
const SESSION_CAP_SECONDS = 300;

const exporting = process.argv.slice(2).includes('--export');
const pool = createPool();

const { rows: sessions } = await pool.query(`
  select s.id, s.participant, s.condition, s.scenario, s.confidence, s.sus_score,
         s.started_at, s.finished_at
    from study_sessions s
   order by s.started_at`);

if (sessions.length === 0) {
  console.error('No sessions recorded yet. The study has not been run.');
  console.error('The harness is ready: docs/mttr-study-preregistration.md describes the protocol.');
  await pool.end();
  process.exit(2);
}

const { rows: relevance } = await pool.query(
  `select scenario, source_url from study_relevance`,
).catch(() => ({ rows: [] }));

const relevantByScenario = relevance.reduce((acc, r) => {
  (acc[r.scenario] ??= new Set()).add(r.source_url);
  return acc;
}, {});

/**
 * Time from session_started to the first match_opened whose document is on this
 * scenario's relevance list. Censored at the cap when there is no such event —
 * which is the failure the control arm is expected to produce, and dropping it would
 * delete the finding.
 */
async function timeToRelevant(session) {
  const { rows } = await pool.query(
    `select kind, payload, at from study_events where session_id = $1 order by at`,
    [session.id],
  );

  const started = rows.find((r) => r.kind === 'session_started');
  if (started === undefined) return { seconds: SESSION_CAP_SECONDS, censored: true };

  const relevant = relevantByScenario[session.scenario];
  const hit = rows.find(
    (r) => r.kind === 'match_opened' && (relevant === undefined || relevant.has(r.payload)),
  );
  if (hit === undefined) return { seconds: SESSION_CAP_SECONDS, censored: true };

  const seconds = (new Date(hit.at).getTime() - new Date(started.at).getTime()) / 1000;
  return { seconds: Math.min(seconds, SESSION_CAP_SECONDS), censored: false };
}

const measured = [];
for (const session of sessions) {
  measured.push({ ...session, ...(await timeToRelevant(session)) });
}

const arm = (condition) => measured.filter((m) => m.condition === condition).map((m) => m.seconds);
const control = arm('control');
const treatment = arm('treatment');

const result = compareConditions({ control, treatment, censoredCap: SESSION_CAP_SECONDS });

const row = (label, group, censored) =>
  `${label.padEnd(11)} n=${String(group.n).padStart(2)}  mean ${group.mean.toFixed(1).padStart(6)} s` +
  `  sd ${group.sd.toFixed(1).padStart(6)}  median ${group.median.toFixed(1).padStart(6)}` +
  `  censored ${censored}`;

console.log(`\nMTTR study — time to first relevant prior incident\n`);
console.log(row('control', result.control, result.censored.control));
console.log(row('treatment', result.treatment, result.censored.treatment));

console.log(
  `\nCohen's d ${result.d.d.toFixed(3)}  95% CI [${result.d.ci[0].toFixed(3)}, ${result.d.ci[1].toFixed(3)}]`,
);
console.log(`Welch t(${result.df.toFixed(1)}) = ${result.t.toFixed(3)}, p = ${result.p.toFixed(4)}`);

// The falsification condition, registered before the data existed.
const straddlesZero = result.d.ci[0] <= 0 && result.d.ci[1] >= 0;
console.log(
  straddlesZero
    ? '\nThe interval includes zero. H1 is not supported by this sample (§7.6).'
    : '\nThe interval excludes zero.',
);

if (result.excludingCensored !== null) {
  const s = result.excludingCensored;
  console.log(
    `\nSensitivity, censored observations dropped: d ${s.d.d.toFixed(3)}, p ${s.p.toFixed(4)},` +
      ` n ${s.control.n}/${s.treatment.n}`,
  );
  const agrees = (s.d.ci[0] <= 0 && s.d.ci[1] >= 0) === straddlesZero;
  console.log(
    agrees
      ? '  Agrees with the primary analysis.'
      : '  DISAGREES with the primary analysis — §7.6 requires both be reported and neither chosen.',
  );
}

const withSus = measured.filter((m) => m.sus_score !== null);
if (withSus.length > 0) {
  const mean = withSus.reduce((sum, m) => sum + Number(m.sus_score), 0) / withSus.length;
  console.log(`\nSUS  mean ${mean.toFixed(1)} over ${withSus.length} participant(s)`);
}

const withConfidence = measured.filter((m) => m.confidence !== null);
for (const condition of ['control', 'treatment']) {
  const values = withConfidence.filter((m) => m.condition === condition);
  if (values.length > 0) {
    const mean = values.reduce((sum, m) => sum + m.confidence, 0) / values.length;
    console.log(`Confidence (${condition}) mean ${mean.toFixed(2)} over ${values.length}`);
  }
}

console.log(
  `\nLimitations are registered in docs/mttr-study-preregistration.md and belong beside` +
    ` any of these numbers that get quoted.`,
);

if (exporting) {
  await mkdir(EXPORT_DIR, { recursive: true });
  await writeFile(
    join(EXPORT_DIR, 'sessions.json'),
    `${JSON.stringify(measured, null, 2)}\n`,
    'utf8',
  );
  console.log(`\nExported ${measured.length} session(s) to fixtures/study/sessions.json`);
}

await pool.end();
