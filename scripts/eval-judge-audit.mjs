// How far can the judge be trusted? A person rates a sample of the notes' bullets
// against their cited lines, blind to the judge's verdict, and agreement is reported.
//
//   node scripts/eval-judge-audit.mjs <your-name> [--sample 30]
//
// Reads the latest notes run on the test split. Saves after every answer.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const [reviewer] = process.argv.slice(2);
const size = process.argv.includes('--sample') ? Number(process.argv[process.argv.indexOf('--sample') + 1]) : 30;
if (!reviewer) {
  console.error('usage: node scripts/eval-judge-audit.mjs <your-name> [--sample 30]');
  process.exit(1);
}

const run = JSON.parse(await readFile(join(ROOT, 'docs', 'eval', 'results-v2', 'notes-test.json'), 'utf8'));
const meetings = new Map();
for (const f of ['meetings-a.jsonl', 'meetings-b.jsonl']) {
  for (const line of (await readFile(join(ROOT, 'fixtures', 'eval-v2', f), 'utf8')).split(/\r?\n/)) {
    if (line.trim()) {
      const m = JSON.parse(line);
      meetings.set(m.id, m);
    }
  }
}

// Every judged bullet, in a fixed shuffled order, so two reviewers see the same sample.
const all = run.result.meetings.flatMap((m) => m.verdicts.map((v, i) => ({ key: `${m.id}#${i}`, meetingId: m.id, ...v })));
let seed = 7;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const sample = all.map((x) => [rand(), x]).sort((a, b) => a[0] - b[0]).slice(0, size).map(([, x]) => x);

const out = join(ROOT, 'docs', 'eval', 'results-v2', `judge-audit-${reviewer.toLowerCase()}.json`);
await mkdir(dirname(out), { recursive: true });
const answers = existsSync(out) ? JSON.parse(await readFile(out, 'utf8')) : {};
const SCORE = { no: 1, partial: 2, supports: 3 };

const rl = createInterface({ input: process.stdin, output: process.stdout });
for (const [i, b] of sample.entries()) {
  if (answers[b.key]) continue;
  const m = meetings.get(b.meetingId);
  console.log(`\n────────── ${i + 1}/${sample.length} · ${m.title}`);
  // The judge saw only the cited lines; so should you. Older runs did not keep them.
  const cited = new Set(b.segmentIds ?? m.lines.map((l) => l.id));
  for (const l of m.lines) if (cited.has(l.id)) console.log(`  ${l.speaker}: ${l.text}`);
  console.log(`\nNote (${b.section}): ${b.text}`);
  let a = '';
  while (!['s', 'p', 'n'].includes(a)) {
    a = (await rl.question('Do the lines support this note? s = fully, p = partly, n = no: ')).trim().toLowerCase();
  }
  answers[b.key] = { human: { s: 'supports', p: 'partial', n: 'no' }[a], judge: b.verdict };
  await writeFile(out, JSON.stringify(answers, null, 2));
}
rl.close();

const { weightedKappa } = await import(new URL('../packages/eval/dist/index.js', import.meta.url).href);
const pairs = sample.map((b) => [SCORE[answers[b.key].human], SCORE[answers[b.key].judge]]);
const agree = pairs.filter(([h, j]) => h === j).length;
console.log(`\nJudge agreed with you on ${agree}/${pairs.length} · weighted kappa ${weightedKappa(pairs, 3).toFixed(3)}`);
console.log(`Saved to ${out}`);
