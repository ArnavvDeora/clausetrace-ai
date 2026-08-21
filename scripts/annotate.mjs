// Marks entity spans in drafted segments. The annotator decides what is an entity;
// this computes where it is, because offsets are arithmetic rather than judgement and
// hand-computing them is where the minutes and the mistakes go.
//
// Usage:
//   pnpm annotate --annotator aditi --split dev
//   pnpm annotate --annotator naman --split dev --overlap   # the agreement set
//
// Commands, one per line:
//   <TYPE> <value>   mark a span, e.g. ERROR_CODE ERR_5011
//   undo             remove the last mark
//   none             this segment contains no entities
//   done             save and move on
//   skip             leave this segment for someone else
//   quit             stop; everything already saved stays saved
import { readFile, appendFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { locate, parseCommand, toSegment } from '../packages/eval/dist/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DRAFTS = join(ROOT, 'fixtures', 'benchmark', 'drafts.jsonl');
const SEGMENTS = join(ROOT, 'fixtures', 'benchmark', 'segments.jsonl');

const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? fallback : (argv[i + 1] ?? fallback);
};

const annotator = flag('annotator', '');
const split = flag('split', 'dev');
const overlap = argv.includes('--overlap');

if (annotator === '') {
  console.error('usage: pnpm annotate --annotator <your-name> [--split dev|test] [--overlap]');
  console.error('Your name is what makes inter-annotator agreement measurable (§7.2).');
  process.exit(2);
}
if (split !== 'dev' && split !== 'test') {
  console.error(`--split must be dev or test, not ${split}`);
  process.exit(2);
}
if (!existsSync(DRAFTS)) {
  console.error('No drafts yet. Run: pnpm draft');
  process.exit(2);
}

const readJsonl = async (path) =>
  existsSync(path)
    ? (await readFile(path, 'utf8'))
        .split(/\r?\n/)
        .filter((l) => l.trim() !== '')
        .map((l) => JSON.parse(l))
    : [];

const drafts = await readJsonl(DRAFTS);
const done = await readJsonl(SEGMENTS);

const mineAlready = new Set(done.filter((s) => s.annotator === annotator).map((s) => s.id));
const annotatedByAnyone = new Set(done.map((s) => s.id));

// The overlap set is the only reason κ can be reported, and agreement with yourself is
// not agreement — so this mode shows only what somebody else has already done.
const queue = drafts.filter((d) =>
  overlap ? annotatedByAnyone.has(d.id) && !mineAlready.has(d.id) : !annotatedByAnyone.has(d.id),
);

if (queue.length === 0) {
  console.log(
    overlap
      ? 'Nothing to double-annotate yet — somebody has to go first.'
      : 'Every draft has been annotated. Run `pnpm draft` for more, or use --overlap.',
  );
  process.exit(0);
}

const rl = createInterface({ input: process.stdin, output: process.stdout });

// Lines are pulled from the iterator rather than through rl.question: with piped
// input, question() takes one line and readline drops the rest on the floor, so a
// scripted session silently loses every command after the first. Ctrl-D or the end of
// a pipe ends the iterator, which is answered with quit rather than a stack trace.
const lines = rl[Symbol.asyncIterator]();

const ask = async (prompt) => {
  process.stdout.write(prompt);
  const { value, done } = await lines.next();
  if (done) {
    process.stdout.write('\n');
    return 'quit';
  }
  return value;
};

console.log(`
${queue.length} segment(s) to annotate as "${annotator}" into the ${split} split${
  overlap ? ' (agreement set)' : ''
}.

  <TYPE> <value>   mark a span — ERROR_CODE, SERVICE_NAME, FILE_PATH, API_ENDPOINT, STACK_TRACE
  none / done / undo / skip / quit

Mark what was said. "the payment service" is not a SERVICE_NAME; payment-svc is.
`);

let saved = 0;

for (const [index, draft] of queue.entries()) {
  const marks = [];
  console.log(`\n[${index + 1}/${queue.length}]  ${draft.speaker ?? '—'}\n`);
  console.log(`  ${draft.text}\n`);

  let action = 'done';
  for (;;) {
    const command = parseCommand(await ask('> '));

    if (command.kind === 'empty') continue;
    if (command.kind === 'error') {
      console.log(`  ✗ ${command.message}`);
      continue;
    }
    if (command.kind === 'quit') {
      action = 'quit';
      break;
    }
    if (command.kind === 'skip') {
      action = 'skip';
      break;
    }
    if (command.kind === 'none') {
      marks.length = 0;
      break;
    }
    if (command.kind === 'done') break;
    if (command.kind === 'undo') {
      const removed = marks.pop();
      console.log(removed ? `  ↩ removed ${removed.value}` : '  nothing to undo');
      continue;
    }

    const found = locate(draft.text, command.value);
    if (!found.ok) {
      console.log(
        found.reason === 'ambiguous'
          ? `  ✗ "${command.value}" appears more than once — include enough text to be unique`
          : `  ✗ "${command.value}" is not in this segment (a typo, usually)`,
      );
      console.log(`    ${draft.text}`);
      continue;
    }

    marks.push({ type: command.type, value: command.value });
    console.log(`  ✓ ${command.type} ${found.span.start}–${found.span.end}`);
  }

  if (action === 'quit') break;
  if (action === 'skip') continue;

  const segment = toSegment({
    id: draft.id,
    text: draft.text,
    split,
    annotator,
    marks,
  });
  await appendFile(SEGMENTS, `${JSON.stringify(segment)}\n`, 'utf8');
  saved += 1;
}

rl.close();
console.log(`\n${saved} segment(s) written to fixtures/benchmark/segments.jsonl.`);
console.log('Score them with: pnpm eval:entities');
