// A teammate checks the evaluation labels before the test split is scored.
//
//   node scripts/eval-review.mjs <meetings|contradictions|tickets> <your-name>
//
// Each item is shown with its label. Press Enter to agree, or type a different label
// (and, for meetings, a note on the decisions and action items). Answers are saved after
// every item, so stopping and starting again picks up where you left off. At the end it
// prints Cohen's kappa between the author's labels and yours: that number goes in the
// report, and every disagreement is settled before the final run.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const [dataset, reviewer] = process.argv.slice(2);
const LABELS = {
  meetings: ['incident', 'standup', 'planning', 'brainstorm'],
  contradictions: ['contradicts', 'updates', 'consistent'],
  tickets: ['create', 'comment', 'skip'],
};
if (!LABELS[dataset] || !reviewer) {
  console.error('usage: node scripts/eval-review.mjs <meetings|contradictions|tickets> <your-name>');
  process.exit(1);
}

const dir = join(ROOT, 'fixtures', 'eval-v2');
const files = dataset === 'meetings' ? ['meetings-a.jsonl', 'meetings-b.jsonl'] : [`${dataset}.jsonl`];
const items = [];
for (const f of files) {
  for (const line of (await readFile(join(dir, f), 'utf8')).split(/\r?\n/)) if (line.trim()) items.push(JSON.parse(line));
}

const out = join(dir, 'reviews', `${dataset}-${reviewer.toLowerCase()}.json`);
await mkdir(dirname(out), { recursive: true });
const answers = existsSync(out) ? JSON.parse(await readFile(out, 'utf8')) : {};

const labelOf = (item) =>
  dataset === 'meetings' ? item.type : dataset === 'contradictions' ? item.gold : item.gold.action;

function show(item) {
  console.log(`\n────────── ${item.id} (${Object.keys(answers).length + 1}/${items.length})`);
  if (dataset === 'meetings') {
    console.log(`${item.title}${item.agenda ? `\nAgenda: ${item.agenda.join(' | ')}` : ''}`);
    for (const l of item.lines) console.log(`  ${l.speaker}: ${l.text}`);
    console.log(`\nDecisions:    ${item.gold.decisions.join(' | ') || '(none)'}`);
    console.log(`Action items: ${item.gold.actionItems.map((a) => `${a.text}${a.owner ? ` [${a.owner}]` : ''}`).join(' | ') || '(none)'}`);
    if (item.gold.agendaStatus) console.log(`Agenda:       ${Object.entries(item.gold.agendaStatus).map(([k, v]) => `${k} = ${v}`).join(' | ')}`);
    if (item.gold.ticketRequests?.length) console.log(`Ticket asked: ${item.gold.ticketRequests.join(' | ')}`);
  } else if (dataset === 'contradictions') {
    console.log(`Earlier:  ${item.earlier}\nNew:      ${item.decision}`);
    console.log('  contradicts = a different option for the same question; updates = same choice, a detail changed;\n  consistent = agrees, or is about something else');
  } else {
    console.log(`Item: ${item.item.text}${item.item.owner ? ` [${item.item.owner}]` : ''}`);
    for (const l of item.lines) console.log(`  ${l.speaker}: ${l.text}`);
    console.log('Open issues:');
    for (const i of item.existing) console.log(`  #${i.number} ${i.title} — ${i.body}`);
    if (item.gold.number) console.log(`(labelled as a comment on #${item.gold.number})`);
  }
  console.log(`\nLabel: ${labelOf(item)}`);
}

const rl = createInterface({ input: process.stdin, output: process.stdout });
for (const item of items) {
  if (answers[item.id]) continue;
  show(item);
  let label = labelOf(item);
  for (;;) {
    const a = (await rl.question(`Enter to agree, or type ${LABELS[dataset].join('/')}: `)).trim();
    if (a === '' || LABELS[dataset].includes(a)) {
      if (a !== '') label = a;
      break;
    }
  }
  let note = '';
  if (dataset === 'meetings') note = (await rl.question('Anything wrong with the decisions / action items? (Enter if not): ')).trim();
  answers[item.id] = { label, note };
  await writeFile(out, JSON.stringify(answers, null, 2));
}
rl.close();

const { cohensKappa } = await import(new URL('../packages/eval/dist/index.js', import.meta.url).href);
const pairs = items.map((i) => [labelOf(i), answers[i.id].label]);
const disagreements = items.filter((i) => labelOf(i) !== answers[i.id].label || answers[i.id].note);
console.log(`\nAgreement: ${pairs.filter(([a, b]) => a === b).length}/${pairs.length} · Cohen's kappa ${cohensKappa(pairs).toFixed(3)}`);
for (const d of disagreements) console.log(`  ${d.id}: author ${labelOf(d)}, ${reviewer} ${answers[d.id].label}${answers[d.id].note ? ` — ${answers[d.id].note}` : ''}`);
console.log(`Saved to ${out}`);
