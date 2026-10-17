// Plays the three-meeting demo story. Each meeting is opened without a type, so the
// classifier names it on screen; replayed; left long enough for notes and the type to
// land; then closed, so the next meeting can remember it.
//
//   pnpm demo:story          starts everything, then plays the story
//   node scripts/demo-story.mjs [--auto]   plays it against an api and web already up
//
// --auto skips the pause between meetings; without it the presenter presses Enter.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const MEETINGS = [
  {
    title: 'Auth service planning',
    script: 'fixtures/story/1-planning.script.json',
    pointAt: [
      'the type chip naming the meeting about a minute in',
      'notes filling in: decisions, action items with owners, the open question',
      'press a note: the transcript lines it came from light up',
    ],
  },
  {
    title: 'Wednesday standup',
    script: 'fixtures/story/2-standup.script.json',
    pointAt: [
      '"Open from earlier meetings" at the top: Dev\'s and Arun\'s items from planning',
      'the notes switching to a standup shape: updates and blockers',
    ],
  },
  {
    title: 'Login rework',
    script: 'fixtures/story/3-planning.script.json',
    pointAt: [
      'the red ⚠ card: this meeting just contradicted the Redis decision',
      'then, in Ask: "why did we choose Redis for sessions?" — a cited answer from memory',
      'later, the room reverses itself and raises the expiry: an "updates" card',
    ],
  },
];

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function replay(meetingId, script) {
  return new Promise((done, failed) => {
    const child = spawn(process.execPath, ['apps/ingest-worker/dist/index.js'], {
      cwd: ROOT,
      stdio: 'ignore',
      env: {
        ...process.env,
        MEETING_ID: meetingId,
        AUDIO_SOURCE: 'wav',
        ASR_PROVIDER: 'stub',
        REPLAY_WAV: resolve(ROOT, 'fixtures/story/story.wav'),
        REPLAY_SCRIPT: resolve(ROOT, script),
      },
    });
    child.on('exit', (code) => (code === 0 ? done() : failed(new Error(`replay exited ${code}`))));
  });
}

async function post(apiUrl, path, body) {
  const res = await fetch(`${apiUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return res.headers.get('content-type')?.includes('json') ? res.json() : null;
}

/** Its memory exists once the summary does; the next meeting needs it to remember. */
async function closeAndRemember(apiUrl, meetingId, log) {
  await post(apiUrl, `/api/meetings/${meetingId}/close`);
  for (let i = 0; i < 45; i++) {
    await wait(2000);
    if ((await fetch(`${apiUrl}/api/meetings/${meetingId}/summary`)).ok) return;
  }
  log('  (no summary after 90 s — is a model configured? carrying on)');
}

export async function runStory({ apiUrl, webUrl, orgId, openUrl, auto, log }) {
  const ask = auto ? null : createInterface({ input: process.stdin, output: process.stdout });

  for (const [i, m] of MEETINGS.entries()) {
    const { id } = await post(apiUrl, '/api/meetings', { orgId, title: m.title });
    await post(apiUrl, `/api/meetings/${id}/consume`);
    openUrl(`${webUrl}/?meeting=${id}`);
    log(`Meeting ${i + 1} of ${MEETINGS.length}: ${m.title}`);
    await wait(4000);

    await replay(id, m.script);
    log('  The call has finished; giving notes and the type a moment to land');
    await wait(40_000);

    console.log('\n  Point at:');
    for (const p of m.pointAt) console.log(`   • ${p}`);
    console.log('');

    if (ask) await ask.question('  Press Enter to close this meeting and move on… ');
    await closeAndRemember(apiUrl, id, log);
    log(`  Closed: "${m.title}" is now in the team's memory`);
  }

  ask?.close();
  openUrl(`${webUrl}/?org=${orgId}`);
  log('The story is over: the front door now lists all three meetings');
}

// Standalone: the api and the web are already running.
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const apiUrl = `http://localhost:${process.env.PORT ?? 8080}`;
  const webUrl = `http://localhost:${process.env.WEB_PORT ?? 5173}`;
  const { createPool } = await import('../apps/api/dist/db/pool.js');
  const { ensureOrg } = await import('../apps/api/dist/db/meetings.js');
  const pool = createPool();
  const orgId = await ensureOrg(pool, 'demo-story');
  await pool.end();
  const openUrl = (url) => {
    console.log(`\n  ▶ ${url}\n`);
    const opener = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['open', [url]];
    spawn(opener[0], opener[1], { stdio: 'ignore', detached: true }).unref();
  };
  await runStory({
    apiUrl,
    webUrl,
    orgId,
    openUrl,
    auto: process.argv.includes('--auto'),
    log: (message) => console.log(message),
  });
}
