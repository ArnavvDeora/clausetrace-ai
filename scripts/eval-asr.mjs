// The §7.4 ASR evaluation: word error rate and technical-term recall over the clip
// set. Runs whichever transcriber ASR_PROVIDER names, through the same code the
// pipeline uses, so what is measured is what ships.
//
// Usage: node scripts/eval-asr.mjs
//   ASR_PROVIDER=faster-whisper  (needs a local server — see the README)
//   ASR_PROVIDER=deepgram DEEPGRAM_API_KEY=...
//
// Requires: pnpm -r build && node scripts/make-clips.mjs
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AsyncQueue } from '../packages/shared/dist/index.js';
import { summariseAsr, technicalTermRecall, wordErrorRate } from '../packages/eval/dist/index.js';
import { makeTranscriber } from '../apps/ingest-worker/dist/factory.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST = join(ROOT, 'fixtures', 'benchmark', 'asr.jsonl');

if (!existsSync(MANIFEST)) {
  console.error('No clips yet. Run: node scripts/make-clips.mjs');
  process.exit(2);
}

const provider = process.env.ASR_PROVIDER;
if (provider === undefined || provider === 'stub') {
  console.error('Set ASR_PROVIDER to a real transcriber — the stub replays a script and');
  console.error('would score a perfect zero against the reference it is reading from.');
  process.exit(2);
}

const clips = (await readFile(MANIFEST, 'utf8'))
  .split(/\r?\n/)
  .filter((l) => l.trim() !== '')
  .map((l) => JSON.parse(l));

const transcriber = await makeTranscriber(process.env);
const WAV_HEADER_BYTES = 44;

/** One clip through the transcriber, joined into a single hypothesis string. */
async function transcribe(clipPath) {
  const wav = await readFile(join(ROOT, clipPath));
  const queue = new AsyncQueue();
  queue.push({
    incidentId: '00000000-0000-4000-8000-000000000000',
    speaker: null,
    pcm: new Uint8Array(wav.subarray(WAV_HEADER_BYTES)),
    ts: new Date(0).toISOString(),
  });
  queue.close();

  const parts = [];
  for await (const segment of transcriber.stream(queue)) {
    if (segment.isFinal) parts.push(segment.text);
  }
  return parts.join(' ');
}

const results = [];
console.log(`\nASR evaluation — ${clips.length} clips, provider ${provider}\n`);
console.log('clip'.padEnd(22), 'WER'.padStart(7), 'terms'.padStart(8), '  lost');

for (const clip of clips) {
  const hypothesis = await transcribe(clip.clip);
  results.push({ reference: clip.reference, hypothesis });

  const recall = technicalTermRecall(clip.reference, hypothesis);
  console.log(
    clip.id.padEnd(22),
    wordErrorRate(clip.reference, hypothesis).toFixed(3).padStart(7),
    `${recall.survived}/${recall.total}`.padStart(8),
    `  ${recall.missed.join(', ')}`,
  );
}

const summary = summariseAsr(results);
console.log(`\nWER ${summary.wer.toFixed(3)}   technical-term recall ${summary.termRecall.toFixed(3)}`);

if (clips.every((c) => c.synthetic === true)) {
  console.log(
    '\nEvery clip is synthetic speech: clean, evenly paced, nobody talking over anybody.',
  );
  console.log('This WER is a floor, not an estimate of a real call. Report it as one.');
}
