// Credential-gated verification against the REAL Deepgram API.
// Requires DEEPGRAM_API_KEY. Not part of CI — nothing here runs without a key.
//   node scripts/live-check.mjs [path/to/real-speech.wav]
import { WavReplaySource } from '../apps/ingest-worker/dist/sources/wav-replay.js';
import { DeepgramTranscriber } from '../apps/ingest-worker/dist/transcribers/deepgram.js';
import { loadKeyterms } from '../apps/ingest-worker/dist/transcribers/keyterms.js';

const key = process.env.DEEPGRAM_API_KEY;
if (!key) {
  console.error('DEEPGRAM_API_KEY is not set — nothing to check.');
  process.exit(2);
}

const wav = process.argv[2] ?? 'fixtures/incident-checkout.wav';
console.log(`streaming ${wav} to Deepgram…`);

const source = new WavReplaySource({ filePath: wav, speaker: 'LiveCheck', realtime: true });
const transcriber = new DeepgramTranscriber({ apiKey: key, keyterms: await loadKeyterms() });

let segments = 0;
let finals = 0;
const started = Date.now();

for await (const seg of transcriber.stream(source.subscribe('live-check'))) {
  segments++;
  if (seg.isFinal) finals++;
  console.log(`${seg.isFinal ? 'FINAL  ' : 'interim'} [${seg.externalId}] ${seg.text}`);
}

const elapsed = ((Date.now() - started) / 1000).toFixed(1);
console.log(`\n${segments} segments (${finals} final) in ${elapsed}s`);

if (segments === 0) {
  console.error('No segments returned. The default fixture is SILENCE — supply real speech:');
  console.error('  node scripts/live-check.mjs path/to/real-speech.wav');
  process.exit(1);
}
process.exit(0);
