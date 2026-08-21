// Aggregates stage lines to p50/p95, which is the only evidence that the §2.4 budget
// holds. Usage: node scripts/latency-report.mjs path/to/api.log
import { readFile } from 'node:fs/promises';

const path = process.argv[2];
if (!path) {
  console.error('usage: node scripts/latency-report.mjs <log-file>');
  process.exit(2);
}

let raw;
try {
  raw = await readFile(path, 'utf8');
} catch {
  console.error(`cannot read ${path}`);
  process.exit(2);
}

const byStage = new Map();

for (const line of raw.split(/\r?\n/)) {
  const start = line.indexOf('{');
  if (start === -1) continue;
  let parsed;
  try {
    parsed = JSON.parse(line.slice(start));
  } catch {
    continue;
  }
  if (parsed?.msg !== 'stage') continue;
  byStage.set(parsed.stage, [...(byStage.get(parsed.stage) ?? []), parsed.durationMs]);
}

if (byStage.size === 0) {
  console.error('no stage lines found — was the api run with the pipeline active?');
  process.exit(1);
}

/** Nearest-rank percentile: with few samples, interpolation invents precision. */
const percentile = (sorted, p) =>
  sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];

console.log('stage'.padEnd(14), 'n'.padStart(6), 'p50 ms'.padStart(9), 'p95 ms'.padStart(9));
for (const [stage, durations] of [...byStage].sort()) {
  const sorted = [...durations].sort((a, b) => a - b);
  console.log(
    stage.padEnd(14),
    String(sorted.length).padStart(6),
    String(percentile(sorted, 50)).padStart(9),
    String(percentile(sorted, 95)).padStart(9),
  );
}
