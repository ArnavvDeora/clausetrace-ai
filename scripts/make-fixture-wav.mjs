// Generates the demo replay WAV: 15s of 16 kHz / 16-bit / mono silence.
// Deterministic, so it is generated rather than committed as a 480 KB binary.
// Must outlast the last cue in fixtures/incident-checkout.script.json (12000 ms).
import { writeFileSync, existsSync, mkdirSync } from 'node:fs';

const OUT = 'fixtures/incident-checkout.wav';
const durationMs = 15_000;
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

if (!existsSync('fixtures')) mkdirSync('fixtures');
writeFileSync(OUT, Buffer.concat([h, Buffer.alloc(dataBytes)]));
console.log(`wrote ${OUT} (${durationMs} ms, ${(44 + dataBytes) / 1024} KB)`);
