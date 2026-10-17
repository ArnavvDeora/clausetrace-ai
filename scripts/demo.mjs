// One command that puts a working war room on screen.
//
// A live demo that needs eight manual steps is a demo that fails, so this does the
// eight: checks the services, migrates, seeds the corpus if it is empty, starts the
// api and the dashboard, opens a meeting, and replays the recorded call into it.
//
// Usage:
//   pnpm demo              # replay the fixture call, then hold the room open
//   pnpm demo --no-replay  # open an empty room and drive it yourself
//   pnpm demo --keep       # reuse the last meeting instead of opening a new one
//   pnpm demo --reset      # clear previous demo meetings first, so a rehearsal does
//                          # not leave five copies of itself in the rail
//   pnpm demo --second     # a *new* meeting describing the same failure in other
//                          # words, so the post-mortem the first one wrote comes back
//                          # in the rail labelled "Ours" (acceptance criterion 6)
//
// Requires: pnpm install && pnpm -r build && pnpm models && pnpm db:up
import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const API_PORT = Number(process.env.PORT ?? 8080);
const WEB_PORT = Number(process.env.WEB_PORT ?? 5173);
const API_URL = `http://localhost:${API_PORT}`;
const WEB_URL = `http://localhost:${WEB_PORT}`;
const LAST_MEETING = join(ROOT, '.demo-meeting');

const argv = process.argv.slice(2);
const replay = !argv.includes('--no-replay');
const keep = argv.includes('--keep');
const second = argv.includes('--second');
const reset = argv.includes('--reset');
const story = argv.includes('--story');

const children = [];
let shuttingDown = false;

function say(step, message) {
  console.log(`\n[36m[${step}][0m ${message}`);
}

function fail(message, hint) {
  console.error(`\n[31m✗ ${message}[0m`);
  if (hint) console.error(`  ${hint}`);
  shutdown(1);
}

function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) child.kill();
  process.exit(code);
}

process.on('SIGINT', () => {
  console.log('\n\nStopping the demo. The meeting stays in the database.');
  shutdown(0);
});

/** Spawns a long-running child whose output is prefixed, so one terminal is enough. */
function start(label, command, args, { env = {}, shell = false } = {}) {
  const child = spawn(command, args, {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    shell,
  });
  children.push(child);

  const prefix = (buf) => {
    for (const line of buf.toString().split(/\r?\n/)) {
      if (line.trim() !== '') console.log(`  [90m${label}[0m ${line}`);
    }
  };
  child.stdout.on('data', prefix);
  child.stderr.on('data', prefix);
  child.on('exit', (code) => {
    if (!shuttingDown && code !== 0) fail(`${label} exited with code ${code}`);
  });
  return child;
}

/** Runs a command to completion, returning its stdout. */
function run(command, args, env = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd: ROOT,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    let out = '';
    child.stdout.on('data', (b) => {
      out += b.toString();
    });
    child.on('exit', (code) =>
      code === 0 ? resolvePromise(out) : reject(new Error(`${command} exited ${code}`)),
    );
  });
}

async function waitFor(label, check, timeoutMs = 60_000) {
  const started = Date.now();
  for (;;) {
    if (await check()) return;
    if (Date.now() - started > timeoutMs) fail(`${label} did not come up within 60 s`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

const reachable = (url) =>
  fetch(url, { signal: AbortSignal.timeout(2000) }).then(
    (r) => r.ok,
    () => false,
  );

// ── Preflight ──────────────────────────────────────────────────────────────────
// Everything that can be wrong is checked before anything is started, so a missing
// prerequisite surfaces in the first five seconds rather than halfway through.

say('1/6', 'Checking prerequisites');

if (!existsSync(join(ROOT, 'apps', 'api', 'dist', 'index.js'))) {
  fail('the api is not built', 'Run: pnpm -r build');
}
if (!existsSync(join(ROOT, 'models'))) {
  fail('the embedding model is missing', 'Run: pnpm models');
}

const { createPool } = await import('../apps/api/dist/db/pool.js');
const { runMigrations } = await import('../apps/api/dist/db/migrate.js');
const { ensureOrg, createMeeting } = await import('../apps/api/dist/db/meetings.js');

const pool = createPool();
try {
  await pool.query('select 1');
} catch {
  fail('Postgres is not reachable', 'Run: pnpm db:up');
}

await runMigrations(pool);

// Compared against the fixtures rather than against zero: mining adds documents
// between demos, and a database holding an older subset would quietly retrieve from
// a corpus smaller than the one being talked about.
const { readdir } = await import('node:fs/promises');
const onDisk = (await readdir(join(ROOT, 'fixtures', 'corpus'))).filter((f) =>
  f.endsWith('.json'),
).length;
const { rows } = await pool.query('select count(*)::int as n from knowledge_docs');

if (rows[0].n < onDisk) {
  say('1/6', `Indexing ${onDisk - rows[0].n} new corpus documents (this takes a minute)`);
  await run(process.execPath, ['scripts/seed-corpus.mjs']);
} else {
  console.log(`  ${rows[0].n} corpus documents indexed`);
}

// Every rehearsal closes a meeting, and every close writes a document the next run
// retrieves. Five identical matches in the rail reads as a broken system rather than
// as five faithful runs, so a rehearsal can clear what it left behind.
if (reset) {
  // Both demo teams, and every memory they wrote: meetings, decisions, summaries.
  // The public corpus has no org and is never touched.
  const demoOrgs = `select id from orgs where name in ('demo-org', 'demo-story')`;
  const { rowCount } = await pool.query(`delete from knowledge_docs where org_id in (${demoOrgs})`);
  await pool.query(`delete from meetings where org_id in (${demoOrgs})`);
  say('1/6', `Cleared ${rowCount} document(s) from previous demo runs`);
}

// ── The room ───────────────────────────────────────────────────────────────────

say('2/6', 'Starting the api');
start('api', process.execPath, ['apps/api/dist/index.js']);
await waitFor('the api', () => reachable(`${API_URL}/api/health`));

say('3/6', 'Starting the dashboard');
// Through a shell on Windows, where pnpm is a .cmd shim that Node 20+ refuses to
// spawn directly — and *not* for node itself, whose path contains a space that an
// unquoted shell command splits into `C:\Program`.
start('web', 'pnpm', ['--filter', '@clausetrace/web', 'dev', '--port', String(WEB_PORT)], {
  shell: process.platform === 'win32',
});
await waitFor('the dashboard', () => reachable(WEB_URL));

if (story) {
  // Three meetings that show everything, with no Discord: the presenter's main path,
  // and the fallback when the live call does not cooperate.
  if (!existsSync(join(ROOT, 'fixtures/story/story.wav'))) {
    await run(process.execPath, ['scripts/make-fixture-wav.mjs', 'fixtures/story/story.wav', '100000']);
  }
  const { runStory } = await import('./demo-story.mjs');
  await runStory({
    apiUrl: API_URL,
    webUrl: WEB_URL,
    orgId: await ensureOrg(pool, 'demo-story'),
    openUrl: (url) => {
      console.log(`\n  ▶ ${url}\n`);
      const opener =
        process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['open', [url]];
      spawn(opener[0], opener[1], { stdio: 'ignore', detached: true }).unref();
    },
    auto: argv.includes('--auto'),
    log: (message) => say('story', message),
  });
  console.log('\n  The api and dashboard stay up for questions. Ctrl-C when you are done.');
  await new Promise(() => {});
}

say('4/6', 'Opening a meeting');
let meetingId;
if (keep && existsSync(LAST_MEETING)) {
  meetingId = (await readFile(LAST_MEETING, 'utf8')).trim();
  console.log(`  reusing ${meetingId}`);
} else {
  const orgId = await ensureOrg(pool, 'demo-org');
  meetingId = await createMeeting(pool, {
    orgId,
    title: second ? 'Checkout errors again — payment-svc' : 'Checkout failures — payment-svc',
    severity: 'SEV-1',
    type: 'incident',
  });
  await writeFile(LAST_MEETING, meetingId, 'utf8');
}

// Starts the stream consumer even if no browser has subscribed yet, so the replay
// below never races a room nobody has opened.
await fetch(`${API_URL}/api/meetings/${meetingId}/consume`, { method: 'POST' });

const url = `${WEB_URL}/?meeting=${meetingId}`;
console.log(`\n[32m  ▶ ${url}[0m\n`);

const opener =
  process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['open', [url]];
spawn(opener[0], opener[1], { stdio: 'ignore', detached: true }).unref();

if (!replay) {
  say('5/6', 'Room open, no replay (--no-replay). Ctrl-C to stop.');
} else {
  say('5/6', 'Giving the browser a moment to connect');
  await new Promise((r) => setTimeout(r, 4000));

  say('6/6', 'Replaying the recorded call — watch the transcript and the rail');
  await run(process.execPath, ['apps/ingest-worker/dist/index.js'], {
    MEETING_ID: meetingId,
    AUDIO_SOURCE: 'wav',
    REPLAY_WAV: resolve(ROOT, 'fixtures/incident-checkout.wav'),
    REPLAY_SCRIPT: resolve(
      ROOT,
      second ? 'fixtures/incident-followup.script.json' : 'fixtures/incident-checkout.script.json',
    ),
  });

  console.log(
    second
      ? `
[32m  The second call has finished playing.[0m

  Look at "Seen before". A match labelled [1mOurs[0m is the post-mortem the first
  meeting wrote minutes ago, retrieved because this call described the same failure
  in different words. That is the loop.

  Ctrl-C when you are done.
`
      : `
[32m  The call has finished playing.[0m

  Try, in this order:
    1. Click an entity chip — its mentions ring, everything else dims
    2. Click MITIGATING on the stepper — the state moves once the server confirms
    3. Turn wi-fi off and on — the pill goes Offline, then the room comes back whole
    4. Click "Close meeting", then "Post-mortem ready" — read what it wrote
    5. Leave this running, and in another terminal: [1mpnpm demo --second[0m

  Ctrl-C when you are done.
`,
  );
}

// Held open deliberately: the api and dashboard stay up for the walkthrough above.
await new Promise(() => {});
