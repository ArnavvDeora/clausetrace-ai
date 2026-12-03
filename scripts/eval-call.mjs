#!/usr/bin/env node
/**
 * CT-17: replays the Call 1 fixture through the real notes engine (live updates every
 * 8 lines, then the close pass) and scores it against the "CHECK AFTER CALL 1" gold.
 *
 *   pnpm -r build
 *   node --env-file=.env scripts/eval-call.mjs [--fixture fixtures/eval-v2/call1] [--json]
 *   node --env-file=.env scripts/eval-call.mjs --glossary fixtures/eval-v2/call1/glossary.json   # with a team glossary (spec §3)
 *
 * Needs a model (GROQ_API_KEY); without one it says so and exits 0, so CI can run it.
 * The offline check of the same fixture is apps/api/test/eval/call1-fixture.test.ts.
 */
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const fixtureDir = join(ROOT, argv.includes('--fixture') ? argv[argv.indexOf('--fixture') + 1] : 'fixtures/eval-v2/call1');

if (!process.env.GROQ_API_KEY) {
  console.log('eval-call: skipped, no GROQ_API_KEY set (run with node --env-file=.env scripts/eval-call.mjs).');
  process.exit(0);
}

const api = (p) => import(new URL(`../apps/api/dist/${p}`, import.meta.url).href);
const pkg = (name) => import(new URL(`../packages/${name}/dist/index.js`, import.meta.url).href);

const { chooseLlm } = await api('llm.js');
const { createNotesEngine } = await api('pipeline/notes.js');
const { PLAYBOOKS } = await pkg('playbooks');
const { repair, loadKeyterms, compileSoundsLike } = await pkg('nlp');
const { extractEntities } = await pkg('extract');
const { scoreCall } = await import(pathToFileURL(join(fixtureDir, 'score.mjs')).href);

const transcript = JSON.parse(await readFile(join(fixtureDir, 'transcript.json'), 'utf8'));
const gold = JSON.parse(await readFile(join(fixtureDir, 'gold.json'), 'utf8'));

// A free tier's per-minute limit is not the model's mistake: wait it out.
const base = chooseLlm(process.env);
if (base === null) {
  console.log('eval-call: skipped, no model could be configured.');
  process.exit(0);
}
let calls = 0;
let waits = 0;
const llm = {
  async complete(req) {
    for (let attempt = 0; ; attempt++) {
      try {
        calls++;
        return await base.complete(req);
      } catch (err) {
        const limited = /429/.test(`${err?.message ?? ''} ${(err?.failures ?? []).join(' ')}`);
        if (!limited || attempt >= 5) throw err;
        waits++;
        await new Promise((r) => setTimeout(r, 15_000 * (attempt + 1)));
      }
    }
  },
};

const keyterms = await loadKeyterms();
// A team glossary, as the api would load it for this team: sounds-like rules for the
// repair, accepted terms for the dictionary and the notes calls' spelling reference.
const glossaryArg = argv.includes('--glossary') ? argv[argv.indexOf('--glossary') + 1] : null;
const glossary = glossaryArg ? JSON.parse(await readFile(join(ROOT, glossaryArg), 'utf8')) : [];
const teamTerms = glossary.map((g) => g.term);
const teamRules = compileSoundsLike(glossary);
const MID = '00000000-0000-4000-8000-0000000c0001';
const lines = transcript.lines.map((l, i) => ({
  type: 'transcript:segment',
  meetingId: MID,
  seq: `${i + 1}-0`,
  segmentId: l.id,
  speaker: l.speaker,
  // The same repair the pipeline runs before persistence.
  text: repair(l.text, [...teamTerms, ...keyterms], teamRules),
  isFinal: true,
  ts: transcript.meetingDate,
}));

let notes = {};
let title = transcript.title;
const requested = [];
const errors = [];
const logs = [];
const engine = createNotesEngine({
  meetingId: MID,
  llm,
  startedAt: transcript.meetingDate,
  everySegments: 8,
  playbook: async () => PLAYBOOKS.planning,
  save: async (_v, n) => {
    notes = n;
  },
  emit: () => undefined,
  title: {
    read: async () => title,
    save: async (from, to) => (title === from ? ((title = to), true) : false),
    emit: () => undefined,
  },
  onTicketRequested: (item) => requested.push(item.text),
  onError: (err) => errors.push(String(err?.message ?? err)),
  log: (l) => logs.push(l),
  ...(teamTerms.length > 0 ? { glossary: async () => teamTerms } : {}),
});

const t0 = performance.now();
for (const l of lines) {
  engine.add(l);
  await engine.tick();
}
await engine.flush();
const live = structuredClone(notes);
await engine.closePass(lines);
const seconds = Math.round((performance.now() - t0) / 100) / 10;

const transcriptText = lines.map((l) => l.text).join('\n');
const extracted = extractEntities(transcriptText).map((e) => e.rawValue);
const liveScore = scoreCall({ notes: live, requested, gold, transcriptText, extracted });
const finalScore = scoreCall({ notes, requested, gold, transcriptText, extracted });

// Spelled exactly as the glossary has it, in the repaired transcript and in the final notes.
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const exact = (hay, term) => new RegExp(`(?<![A-Za-z0-9_])${escape(term)}(?![A-Za-z0-9_])`).test(hay);
const notesText = Object.values(notes).flat().map((b) => b.text).join('\n');
const glossaryScore = {
  terms: teamTerms.length,
  inTranscript: teamTerms.filter((t) => exact(transcriptText, t)),
  inNotes: teamTerms.filter((t) => exact(notesText, t)),
};

if (argv.includes('--json')) {
  console.log(JSON.stringify({ live: liveScore, final: finalScore, notes, title, calls, waits, errors, seconds, glossary: glossaryScore }, null, 2));
} else {
  const pct = (x) => (x === null ? 'n/a' : `${Math.round(x * 100)}%`);
  console.log(`eval-call: ${transcript.lines.length} lines, ${calls} model calls (${waits} rate-limit waits), ${seconds}s, ${errors.length} failed updates`);
  console.log(`title: ${title}`);
  for (const [name, s] of [['live (before close pass)', liveScore], ['final (after close pass)', finalScore]]) {
    console.log(`\n${name}`);
    console.log(`  decisions     ${pct(s.decisions.recall)}${s.decisions.missed.length ? `  missed: ${s.decisions.missed.join(' | ')}` : ''}`);
    console.log(`  action items  ${pct(s.actionItems.recall)}${s.actionItems.missed.length ? `  missed: ${s.actionItems.missed.join(' | ')}` : ''}`);
    console.log(`  open qs       ${pct(s.openQuestions.recall)}${s.openQuestions.wronglyOpen.length ? `  wrongly open: ${s.openQuestions.wronglyOpen.join(' | ')}` : ''}`);
    console.log(`  owners        ${pct(s.owners.accuracy)} (${s.owners.correct}/${s.owners.of})`);
    console.log(`  due dates     ${pct(s.due.accuracy)} (${s.due.correct}/${s.due.of})`);
    console.log(`  tickets       ${pct(s.tickets.recall)}  requested: ${s.tickets.requested.join(' | ') || '(none)'}`);
    console.log(`  junk bullets  ${s.junk.count}${s.junk.count ? `: ${s.junk.bullets.join(' | ')}` : ''}`);
    console.log(`  extra         decisions: ${s.extra.decisions.join(' | ') || '-'}; actions: ${s.extra.actionItems.join(' | ') || '-'}`);
  }
  console.log(`\nentities: ${pct(finalScore.entities.presentAfterRepair)} of checklist terms in the repaired transcript; ${pct(finalScore.entities.extracted)} extracted by @clausetrace/extract`);
  if (finalScore.entities.missingFromText.length) console.log(`  not in text: ${finalScore.entities.missingFromText.join(', ')}`);
}
