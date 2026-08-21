// Synthesises the ASR evaluation clips (§7.4) from drafted dialogue, using the
// speech voices Windows already has. Free, reproducible, and it produces exact
// reference transcripts — which is the part that is otherwise expensive.
//
// What it is not: real humans on a real call. Synthetic speech is clean, evenly
// paced, and never talks over anybody, so **the word error rate this produces is a
// floor rather than an estimate** and the report has to say so. What it does measure
// honestly is the failure §7.4 exists for: a synthesiser reading "payment-svc" aloud
// produces exactly the sound a transcriber turns into "payment service", which is the
// technical-term loss that breaks retrieval.
//
// Usage: node scripts/make-clips.mjs [--limit N] [--force]
import { readFile, writeFile, mkdir, appendFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DRAFTS = join(ROOT, 'fixtures', 'benchmark', 'drafts.jsonl');
const CLIP_DIR = join(ROOT, 'fixtures', 'asr-clips');
const MANIFEST = join(ROOT, 'fixtures', 'benchmark', 'asr.jsonl');

const argv = process.argv.slice(2);
const limitIndex = argv.indexOf('--limit');
const limit = limitIndex === -1 ? 20 : Number(argv[limitIndex + 1] ?? 20);
const force = argv.includes('--force');

if (process.platform !== 'win32') {
  console.error('This uses the Windows speech voices. On macOS, `say -o clip.wav` is the');
  console.error('equivalent; on Linux, `espeak-ng -w clip.wav`. Both need the same 16 kHz mono.');
  process.exit(2);
}

if (!existsSync(DRAFTS)) {
  console.error('No drafts yet. Run: pnpm draft');
  process.exit(2);
}

const lines = (await readFile(DRAFTS, 'utf8'))
  .split(/\r?\n/)
  .filter((l) => l.trim() !== '')
  .map((l) => JSON.parse(l));

// Clips are only worth the disk if there is something in them to lose: a line with no
// technical terms measures nothing §7.4 cares about.
const { extractEntities } = await import('../packages/extract/dist/index.js');
const candidates = lines.filter((l) => extractEntities(l.text).length > 0).slice(0, limit);

if (candidates.length === 0) {
  console.error('No drafted line contains a technical term. Draft more: pnpm draft');
  process.exit(2);
}

await mkdir(CLIP_DIR, { recursive: true });
if (force) await writeFile(MANIFEST, '', 'utf8');

/**
 * 16 kHz, 16-bit, mono — the format the pipeline carries everywhere, so a clip can be
 * fed to the worker as-is rather than resampled by something with its own opinions.
 */
function synthesise(text, outPath, voiceIndex) {
  const script = `
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$voices = @($s.GetInstalledVoices() | Where-Object { $_.Enabled })
if ($voices.Count -gt 0) {
  $s.SelectVoice($voices[${voiceIndex} % $voices.Count].VoiceInfo.Name)
}
$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
$s.SetOutputToWaveFile(${JSON.stringify(outPath)}, $fmt)
$s.Speak(${JSON.stringify(text)})
$s.Dispose()
`;
  execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
    stdio: 'ignore',
  });
}

let made = 0;
for (const [index, line] of candidates.entries()) {
  const clip = join(CLIP_DIR, `${line.id}.wav`);
  if (!force && existsSync(clip)) continue;

  synthesise(line.text, clip, index);
  await appendFile(
    MANIFEST,
    `${JSON.stringify({
      id: line.id,
      clip: `fixtures/asr-clips/${line.id}.wav`,
      reference: line.text,
      speaker: line.speaker,
      synthetic: true,
    })}\n`,
    'utf8',
  );
  made += 1;
  console.log(`spoke\t${line.id}\t${line.text.slice(0, 64)}`);
}

console.log(`\n${made} clip(s) in fixtures/asr-clips, manifest at fixtures/benchmark/asr.jsonl`);
console.log('Every record is marked synthetic:true. The report must not quote this WER');
console.log('as a measurement of real speech — it is a floor.');
