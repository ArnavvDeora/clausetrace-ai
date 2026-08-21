// Drafts war-room dialogue from the mined corpus, so annotators mark spans instead of
// inventing conversations. Writing plausible dialogue is the slow, creative half of
// the job; deciding what counts as a service name is the half that has to stay human.
//
// It deliberately marks NO entities. A benchmark whose labels were suggested by a
// system is a benchmark that system scores well on — prime the annotator with regex
// output and regex F1 rises, prime them with the LLM's and the LLM's rises, and either
// way the number measures agreement with a tool rather than correctness. §7.2 exists
// to compare those two extractors, and that comparison is only worth anything if
// neither of them wrote the answer key.
//
// Usage: pnpm draft [--limit N] [--force]
// Requires: GROQ_API_KEY, pnpm -r build
import { readFile, readdir, appendFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CORPUS = join(ROOT, 'fixtures', 'corpus');
const OUT = join(ROOT, 'fixtures', 'benchmark', 'drafts.jsonl');

const argv = process.argv.slice(2);
const limitIndex = argv.indexOf('--limit');
const limit = limitIndex === -1 ? Infinity : Number(argv[limitIndex + 1] ?? Infinity);
const force = argv.includes('--force');

const key = process.env.GROQ_API_KEY;
if (key === undefined || key === '') {
  console.error('GROQ_API_KEY is required. The drafting model is the only paid-tier part.');
  process.exit(2);
}

const BASE_URL = process.env.GROQ_BASE_URL ?? 'https://api.groq.com/openai/v1';
const MODEL = process.env.GROQ_DRAFT_MODEL ?? 'openai/gpt-oss-120b';
/** Four requests a minute on the free tier; this run is long and paced to survive it. */
const PACE_MS = 15_000;

const SYSTEM = [
  'You write realistic incident war-room dialogue for a research benchmark.',
  'Given an incident report, write 6 to 10 short lines of what engineers said on the call.',
  'Reply with JSON: {"lines":[{"speaker":"Priya","text":"..."}]} and nothing else.',
  'Write speech, not prose: false starts, half sentences, people talking over the fix.',
  'Keep every technical identifier exactly as written in the report — error codes,',
  'service names, file paths, endpoints. Do not invent a tidy narrative.',
  'Use these speakers: Priya, Dev, Arun, Naman, Aditi.',
].join(' ');

/** Already-drafted documents are skipped, so a quota stop resumes rather than restarts. */
async function alreadyDrafted() {
  if (force || !existsSync(OUT)) return new Set();
  const lines = (await readFile(OUT, 'utf8')).split(/\r?\n/).filter((l) => l.trim() !== '');
  return new Set(lines.map((l) => JSON.parse(l).sourceUrl));
}

function render(doc) {
  return [
    `Title: ${doc.title}`,
    doc.symptoms ? `Symptoms: ${doc.symptoms}` : '',
    doc.rootCause ? `Root cause: ${doc.rootCause}` : '',
    doc.resolution ? `Resolution: ${doc.resolution}` : '',
  ]
    .filter((p) => p !== '')
    .join('\n');
}

class QuotaError extends Error {}

async function draft(doc) {
  const res = await fetch(`${BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: MODEL,
      temperature: 0.7,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: render(doc) },
      ],
    }),
  });

  if (res.status === 429) throw new QuotaError('rate limited');
  if (!res.ok) throw new Error(`draft failed: ${res.status}`);

  const body = await res.json();
  const content = body?.choices?.[0]?.message?.content;
  if (typeof content !== 'string') throw new Error('no content');

  const parsed = JSON.parse(content);
  const lines = Array.isArray(parsed?.lines) ? parsed.lines : [];
  return lines
    .filter((l) => typeof l?.text === 'string' && l.text.trim() !== '')
    .map((l) => ({ speaker: typeof l.speaker === 'string' ? l.speaker : null, text: l.text.trim() }));
}

const files = (await readdir(CORPUS)).filter((f) => f.endsWith('.json')).sort();
const seen = await alreadyDrafted();
if (force) await writeFile(OUT, '', 'utf8');

let drafted = 0;
let segments = 0;

for (const file of files) {
  if (drafted >= limit) break;

  const doc = JSON.parse(await readFile(join(CORPUS, file), 'utf8'));
  if (seen.has(doc.sourceUrl)) continue;

  try {
    const lines = await draft(doc);
    for (const [i, line] of lines.entries()) {
      // No entities and no split: a draft is not a benchmark segment until a person
      // has been through it, and the split is assigned at annotation time (§7.7).
      const record = {
        id: `draft-${file.slice(0, 8)}-${String(i + 1).padStart(2, '0')}`,
        text: line.text,
        speaker: line.speaker,
        sourceUrl: doc.sourceUrl,
        entities: [],
      };
      await appendFile(OUT, `${JSON.stringify(record)}\n`, 'utf8');
      segments += 1;
    }
    drafted += 1;
    console.log(`drafted\t${lines.length} lines\t${doc.title.slice(0, 60)}`);
  } catch (err) {
    if (err instanceof QuotaError) {
      console.log(
        `\nStopped early on quota with ${files.length - seen.size - drafted} documents left.` +
          `\n${segments} segments written to fixtures/benchmark/drafts.jsonl.` +
          `\nRun this again after the limit window resets — drafted documents are skipped.`,
      );
      process.exit(3);
    }
    console.error(`FAILED\t${doc.sourceUrl}: ${String(err)}`);
  }

  await new Promise((r) => setTimeout(r, PACE_MS));
}

console.log(`\n${segments} segments from ${drafted} incidents → fixtures/benchmark/drafts.jsonl`);
console.log('Next: pnpm annotate --annotator <your-name> --split dev');
