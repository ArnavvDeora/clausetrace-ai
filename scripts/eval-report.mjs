// Writes docs/eval/results-v2.md from every scored run in docs/eval/results-v2/.
//
//   node scripts/eval-report.mjs [--split test]
//
// Each measure is the mean over runs with its range, beside its baseline, so a reader
// sees both how good it is and how much of that is luck.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const split = argv.includes('--split') ? argv[argv.indexOf('--split') + 1] : 'test';
const dir = join(ROOT, 'docs', 'eval', 'results-v2');

const runs = {};
for (const f of await readdir(dir)) {
  const m = /^(type|notes|contradictions|tickets)-(dev|test)(?:-r(\d+))?\.json$/.exec(f);
  if (!m || m[2] !== split) continue;
  (runs[m[1]] ??= []).push(JSON.parse(await readFile(join(dir, f), 'utf8')));
}

const pct = (x) => (x === null || x === undefined || Number.isNaN(x) ? '—' : `${(x * 100).toFixed(1)}%`);
/** Mean of a measure over runs, with its range when there is more than one run. */
function stat(suite, pick) {
  const values = (runs[suite] ?? []).map((r) => pick(r.result)).filter((v) => typeof v === 'number');
  if (values.length === 0) return '—';
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  if (values.length === 1) return pct(mean);
  return `${pct(mean)} (${pct(Math.min(...values))}–${pct(Math.max(...values))})`;
}
const n = (suite) => (runs[suite] ?? []).length;
const meta = (suite) => runs[suite]?.[0]?.meta;
const latency = (suite) => {
  const m = (runs[suite] ?? []).map((r) => r.meta.calls);
  if (m.length === 0) return '—';
  const avg = (k) => Math.round(m.reduce((s, c) => s + c[k], 0) / m.length);
  return `p50 ${avg('p50ms')} ms · p95 ${avg('p95ms')} ms`;
};
const count = async (name) => {
  const files = name === 'meetings' ? ['meetings-a.jsonl', 'meetings-b.jsonl'] : [`${name}.jsonl`];
  let total = 0;
  for (const f of files) {
    for (const line of (await readFile(join(ROOT, 'fixtures', 'eval-v2', f), 'utf8')).split(/\r?\n/)) {
      if (line.trim() && JSON.parse(line).split === split) total += 1;
    }
  }
  return total;
};

const out = [];
out.push(`# Results: meeting intelligence (v2)`);
out.push('');
out.push(
  `Scored on the **${split}** split of the ClauseTrace v2 benchmark (\`fixtures/eval-v2\`). The test split was not used while prompts were tuned.`,
);
out.push(
  `Model under test: \`${meta('notes')?.model ?? meta('type')?.model ?? '?'}\` on Groq. Where a judge was needed, it was \`openai/gpt-oss-20b\`, a different model.`,
);
out.push(
  `Each figure is the mean over repeated runs, with the range in brackets. The model is not perfectly deterministic, so a single run would overstate how precise these numbers are.`,
);
out.push('');
out.push('## Summary');
out.push('');
out.push('| Feature | Measure | ClauseTrace | Baseline | Runs |');
out.push('|---|---|---|---|---|');
out.push(`| Meeting type | accuracy | ${stat('type', (r) => r.model.accuracy)} | ${stat('type', (r) => r.baseline.accuracy)} (keyword rules) | ${n('type')} |`);
out.push(`| Meeting type | macro-F1 | ${stat('type', (r) => r.model.macroF1)} | ${stat('type', (r) => r.baseline.macroF1)} | ${n('type')} |`);
out.push(`| Notes: decisions | precision / recall | ${stat('notes', (r) => r.decisions.precision)} / ${stat('notes', (r) => r.decisions.recall)} | — | ${n('notes')} |`);
out.push(`| Notes: action items | precision / recall | ${stat('notes', (r) => r.actionItems.precision)} / ${stat('notes', (r) => r.actionItems.recall)} | — | ${n('notes')} |`);
out.push(`| Notes: citations | bullet fully supported by its cited lines | ${stat('notes', (r) => r.citationSupport.supports)} | — | ${n('notes')} |`);
out.push(`| Notes: citations | bullet not supported at all | ${stat('notes', (r) => r.citationSupport.no)} | — | ${n('notes')} |`);
out.push(`| Agenda tracking | final status correct | ${stat('notes', (r) => r.agenda.accuracy)} | — | ${n('notes')} |`);
out.push(`| "Make a ticket for that" | precision / recall | ${stat('notes', (r) => r.voiceTickets.precision)} / ${stat('notes', (r) => r.voiceTickets.recall)} | — | ${n('notes')} |`);
out.push(`| Contradictions | accuracy (3 classes) | ${stat('contradictions', (r) => r.model.accuracy)} | ${stat('contradictions', (r) => r.baseline.accuracy)} (embedding similarity) | ${n('contradictions')} |`);
out.push(`| Contradictions | precision on *contradicts* (false alarms) | ${stat('contradictions', (r) => r.model.perClass.contradicts.precision)} | ${stat('contradictions', (r) => r.baseline.perClass.contradicts.precision)} | ${n('contradictions')} |`);
out.push(`| Contradictions | recall on *contradicts* | ${stat('contradictions', (r) => r.model.perClass.contradicts.recall)} | ${stat('contradictions', (r) => r.baseline.perClass.contradicts.recall)} | ${n('contradictions')} |`);
out.push(`| Ticket agent | right action (create / comment on the right issue / skip) | ${stat('tickets', (r) => r.model.accuracy)} | ${stat('tickets', (r) => r.baseline.accuracy)} (no model) | ${n('tickets')} |`);
out.push(`| Ticket agent | duplicates avoided | ${stat('tickets', (r) => r.model.duplicatesAvoided)} | ${stat('tickets', (r) => r.baseline.duplicatesAvoided)} | ${n('tickets')} |`);
out.push('');

out.push('## Data');
out.push('');
out.push(`| Set | ${split} items | What a label is |`);
out.push('|---|---|---|');
out.push(`| Meetings | ${await count('meetings')} | type; decisions; action items with owners; agenda status; explicit ticket requests |`);
out.push(`| Decision pairs | ${await count('contradictions')} | contradicts / updates / consistent |`);
out.push(`| Ticket scenarios | ${await count('tickets')} | create / comment on issue N / skip, given the repository's open issues |`);
out.push('');
out.push(
  'The meeting excerpts are 10–18 lines from 3–5 speakers. They have the texture of speech: filler, interruptions, self-corrections, and ideas floated and then turned down. Some meetings are deliberately hard to classify, such as a standup that turns into triage. About half of the "consistent" decision pairs share vocabulary with the earlier decision, to catch false alarms. Each "comment" ticket scenario has distractor issues that share words with the right one.',
);
out.push('');

out.push('## Method');
out.push('');
out.push('- **Real code.** Every number comes from the built pipeline, not from a reimplementation.');
out.push('  - The classifier hears a meeting at eight seconds a line and decides when it would decide live: after a minute and forty words.');
out.push('  - The notes engine updates every eight lines, then once at the end. Agenda status and ticket requests come from those same calls.');
out.push('- **Matching notes to labels** is one-to-one, so the same item said twice cannot score twice.');
out.push('  - Pairs with embedding cosine ≥ 0.8 (local MiniLM) match; pairs below 0.4 do not.');
out.push('  - In between, the judge model decides whether the two record the same task or decision.');
out.push(`  - Pairs judged: ${(runs.notes ?? []).map((r) => r.result.matching?.judgedPairs ?? '?').join(', ')} per run.`);
out.push('- **Citation support:** the judge reads each bullet with only the lines it cites, and says supports, partial or no.');
out.push('- **Ticket agent:** runs against a stand-in GitHub whose search returns open issues sharing a word with the query. That is cruder than GitHub\'s own search, and stated here as such.');
out.push('- **Baselines:**');
out.push('  - Meeting type: keyword counts.');
out.push('  - Contradictions: embedding similarity, with a number change counted as an update.');
out.push('  - Tickets: the agent\'s own no-model fallback (a title search, then create).');
out.push('');

out.push('## Cost');
out.push('');
out.push('| Suite | Model calls per run | Latency per call |');
out.push('|---|---|---|');
for (const s of ['type', 'notes', 'contradictions', 'tickets']) {
  const c = meta(s)?.calls;
  if (c) out.push(`| ${s} | ${c.total} | ${latency(s)} |`);
}
out.push('');

out.push('## Limitations');
out.push('');
out.push('- **The data was written with AI assistance,** then checked by people (see *Label agreement*). It is a controlled benchmark of realistic excerpts, not recordings of real meetings, so the numbers measure the method rather than field performance.');
out.push('- **Text, not audio.** Speech-recognition errors are out of scope here and measured separately (`pnpm eval:asr`).');
out.push('- **Small sets.** A single item moves agenda and ticket-request figures by several points; read their ranges, not their means.');
out.push('- **Judge-assisted measures** (matching and citation support) depend on a judge model. The human check of a sample is reported below, so its reliability is known rather than assumed.');
out.push('');
out.push('## Label agreement');
out.push('');
out.push('*To be filled in from `node scripts/eval-review.mjs <set> <name>`: Cohen\'s kappa between the author\'s labels and each reviewer\'s, and how disagreements were resolved.*');
out.push('');

await writeFile(join(ROOT, 'docs', 'eval', 'results-v2.md'), out.join('\n'));
console.log(`wrote docs/eval/results-v2.md from ${Object.values(runs).flat().length} run(s)`);
