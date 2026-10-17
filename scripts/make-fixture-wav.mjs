// Generates a replay WAV of 16 kHz / 16-bit / mono silence. Deterministic, so it is
// generated rather than committed as a binary.
//   node scripts/make-fixture-wav.mjs [outPath] [durationMs]
// The default (15 s) must outlast the last cue in fixtures/incident-checkout.script.json
// (12000 ms); the demo story asks for a longer one.
import { writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const OUT = process.argv[2] ?? 'fixtures/incident-checkout.wav';
const durationMs = Number(process.argv[3] ?? 15_000);
const sampleRate = 16_000;
const numSamples = Math.round((sampleRate * durationMs) / 1000);
const dataBytes = numSamples * 2;

const h = Buffer.alloc(44);
h.write('RIFF', 0);
h.writeUInt32LE(36 + dataBytes, 4);
h.write('WAVE', 8);
h.write('fmt ', 12);
h.writeUInt32LE(16, 16);
h.writeUInt16LE(1, 20);
h.writeUInt16LE(1, 22);
h.writeUInt32LE(sampleRate, 24);
h.writeUInt32LE(sampleRate * 2, 28);
h.writeUInt16LE(2, 32);
h.writeUInt16LE(16, 34);
h.write('data', 36);
h.writeUInt32LE(dataBytes, 40);

if (!existsSync(dirname(OUT))) mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, Buffer.concat([h, Buffer.alloc(dataBytes)]));
console.log(`wrote ${OUT} (${durationMs} ms, ${(44 + dataBytes) / 1024} KB)`);
