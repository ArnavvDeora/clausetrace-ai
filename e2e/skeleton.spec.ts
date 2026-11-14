import { test, expect } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const API_URL = process.env.API_URL ?? 'http://localhost:8080';

/** Shared across both tests — test 2 reloads the page seeded by test 1. */
let meetingId = '';

test.describe.serial('walking skeleton', () => {
  test('a replayed WAV appears as live transcript in the browser', async ({ page }) => {
    meetingId = execFileSync(process.execPath, ['scripts/seed-demo-meeting.mjs'], {
      encoding: 'utf8',
      cwd: ROOT,
    })
      .trim()
      .split('\n')
      .pop()!
      .trim();

    await page.goto(`/?meeting=${meetingId}`);
    // Not "Live": the queue now announces the regex extractor as degraded the moment
    // the consumer starts, which resync does. The pill legitimately goes amber before
    // a word is transcribed, so what this asserts is that the socket is connected.
    await expect(page.getByTestId('status-pill')).not.toContainText('Offline');
    await expect(page.getByText(/no transcript yet/i)).toBeVisible();

    // The browser's meeting:resync already started the API consumer; this is belt
    // and braces for a headless run where no client has subscribed yet.
    await fetch(`${API_URL}/api/meetings/${meetingId}/consume`, { method: 'POST' });

    // Run the built worker directly rather than via `pnpm --filter`, which would
    // set cwd to the package dir and break relative fixture paths. Paths are
    // absolute so the worker's own cwd is irrelevant.
    execFileSync(process.execPath, ['apps/ingest-worker/dist/index.js'], {
      cwd: ROOT,
      env: {
        ...process.env,
        MEETING_ID: meetingId,
        REPLAY_WAV: resolve(ROOT, 'fixtures/incident-checkout.wav'),
        REPLAY_SCRIPT: resolve(ROOT, 'fixtures/incident-checkout.script.json'),
      },
    });

    await expect(
      page.getByText('okay checkout is down, payment-svc is throwing ERR_5011'),
    ).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('pg-primary connections are pinned at max')).toBeVisible({
      timeout: 30_000,
    });

    // Phase 4: the pipeline extracted entities from those lines, persisted them with
    // character offsets, and pushed them down the socket. Highlighting proves the
    // offsets survived the trip — the api's segment id and the browser's are
    // different keys, and a mismatch would fail silently.
    await expect(page.getByTestId('entity-mention').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('entity-chip').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('status-pill')).toContainText('Degraded');
  });

  test('a reload replays history without duplicating segments', async ({ page }) => {
    await page.goto(`/?meeting=${meetingId}`);
    await expect(page.getByTestId('status-pill')).not.toContainText('Offline');
    await expect(page.getByText('pg-primary connections are pinned at max')).toBeVisible({
      timeout: 30_000,
    });

    const texts = await page.getByTestId('segment-text').allTextContents();
    expect(texts.length).toBeGreaterThan(0);
    expect(new Set(texts).size).toBe(texts.length);
  });

  // Acceptance criterion 8. The failure this guards against is invisible: a
  // reconnected page that shows the full transcript beside an empty context rail
  // looks fine and is wrong.
  test('a forced disconnect and reconnect keeps the whole room', async ({ page }) => {
    test.setTimeout(150_000);
    await page.goto(`/?meeting=${meetingId}`);
    await expect(page.getByTestId('status-pill')).not.toContainText('Offline');
    await expect(page.getByTestId('entity-chip').first()).toBeVisible({ timeout: 30_000 });

    // The commander sets the state; the step moves only when the server says so.
    const currentStep = page.locator('li[aria-current="step"]');
    await page.getByRole('button', { name: 'MITIGATING' }).click();
    await expect(currentStep).toHaveText('MITIGATING', { timeout: 10_000 });

    const before = await page.getByTestId('segment-text').allTextContents();
    const entitiesBefore = await page.getByTestId('entity-chip').count();

    await page.context().setOffline(true);
    // The server pings every 10 s with 5 s of grace, so the drop is noticed inside
    // 20 s rather than the 45 s socket.io defaults to.
    await expect(page.getByTestId('status-pill')).toContainText('Offline', { timeout: 40_000 });
    await page.context().setOffline(false);
    await expect(page.getByTestId('status-pill')).not.toContainText('Offline', {
      timeout: 30_000,
    });

    // No reload happened, so anything still on screen survived the drop or came back
    // over resync — the reducer cannot tell the difference, which is the point.
    const after = await page.getByTestId('segment-text').allTextContents();
    expect(after).toEqual(before);
    expect(await page.getByTestId('entity-chip').count()).toBe(entitiesBefore);
    await expect(currentStep).toHaveText('MITIGATING');
  });
});

test('opens on the landing page when no meeting is named', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    "Your team's memory, in the meeting.",
  );
});

// Deliberately outside the serial block, in a meeting nothing has been replayed into:
// the rail must render its empty states on their own, with no pipeline behind them.
test('renders the layout B rail alongside the transcript', async ({ page }) => {
  const id = execFileSync(process.execPath, ['scripts/seed-demo-meeting.mjs'], {
    encoding: 'utf8',
    cwd: ROOT,
  })
    .trim()
    .split('\n')
    .pop()!
    .trim();
  await page.goto(`/?meeting=${id}`);
  await expect(page.getByLabel('Live transcript')).toBeVisible();
  await expect(page.getByLabel('Seen before')).toBeVisible();
  await expect(page.getByLabel('Entities')).toBeVisible();
  // Nothing has run extraction or retrieval yet, so both rail panels say so plainly
  // rather than rendering an empty box.
  await expect(page.getByText(/nothing from memory yet/i)).toBeVisible();
  await expect(page.getByText(/no entities yet/i)).toBeVisible();
});

/**
 * Acceptance criterion 10, the ASR half. Ollama and a faster-whisper server are not
 * installed in CI and are not going to be, so what this proves is everything except
 * the model: the worker buffers real PCM into windows, wraps them in a WAV header,
 * posts them to a server speaking OpenAI's transcription API, and the words come out
 * the other end of the real pipeline into the browser. The model is the one part a
 * fake stands in for.
 */
test.describe.serial('the local asr path', () => {
  let whisper: ChildProcess;
  let whisperPort = 0;

  test.beforeAll(async () => {
    // Its own process: execFileSync below blocks this one's event loop, so a server
    // living here could never answer the request the worker is waiting on.
    whisper = spawn(process.execPath, ['e2e/fake-whisper.mjs'], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    whisperPort = await new Promise<number>((resolvePort, reject) => {
      const timer = setTimeout(() => reject(new Error('fake whisper never started')), 10_000);
      whisper.stdout?.on('data', (buf: Buffer) => {
        const match = /ready (\d+)/.exec(buf.toString());
        if (match) {
          clearTimeout(timer);
          resolvePort(Number(match[1]));
        }
      });
    });
  });

  test.afterAll(() => {
    whisper.kill();
  });

  test('transcribes through a local server, with nothing hosted configured', async ({ page }) => {
    test.setTimeout(150_000);

    const localMeeting = execFileSync(process.execPath, ['scripts/seed-demo-meeting.mjs'], {
      encoding: 'utf8',
      cwd: ROOT,
    })
      .trim()
      .split('\n')
      .pop()!
      .trim();

    await page.goto(`/?meeting=${localMeeting}`);
    await fetch(`${API_URL}/api/meetings/${localMeeting}/consume`, { method: 'POST' });

    execFileSync(process.execPath, ['apps/ingest-worker/dist/index.js'], {
      cwd: ROOT,
      env: {
        ...process.env,
        MEETING_ID: localMeeting,
        AUDIO_SOURCE: 'wav',
        REPLAY_WAV: resolve(ROOT, 'fixtures/incident-checkout.wav'),
        ASR_PROVIDER: 'faster-whisper',
        WHISPER_BASE_URL: `http://127.0.0.1:${whisperPort}/v1`,
        WHISPER_WINDOW_MS: '2000',
        // Deliberately absent: a local build that quietly needed a hosted credential
        // would not be a local build.
        DEEPGRAM_API_KEY: '',
      },
    });

    await expect(page.getByText('pg-primary connections are pinned at max')).toBeVisible({
      timeout: 60_000,
    });
  });
});

/**
 * Acceptance criterion 6: a closed meeting's post-mortem is retrievable as a match by
 * a subsequent meeting. It has been implemented and unit-tested since Phase 5a; this
 * is the first time it is asserted through the product, which is the only place the
 * claim actually matters.
 */
test.describe.serial('the loop', () => {
  test('a second meeting retrieves the post-mortem the first one wrote', async ({ page }) => {
    test.setTimeout(180_000);

    const seed = (): string =>
      execFileSync(process.execPath, ['scripts/seed-demo-meeting.mjs'], {
        encoding: 'utf8',
        cwd: ROOT,
      })
        .trim()
        .split('\n')
        .pop()!
        .trim();

    const replay = (id: string, script: string): void => {
      execFileSync(process.execPath, ['apps/ingest-worker/dist/index.js'], {
        cwd: ROOT,
        env: {
          ...process.env,
          MEETING_ID: id,
          AUDIO_SOURCE: 'wav',
          REPLAY_WAV: resolve(ROOT, 'fixtures/incident-checkout.wav'),
          REPLAY_SCRIPT: resolve(ROOT, script),
        },
      });
    };

    // First call: run it, then close it so a post-mortem is written and indexed.
    const first = seed();
    await page.goto(`/?meeting=${first}`);
    await fetch(`${API_URL}/api/meetings/${first}/consume`, { method: 'POST' });
    replay(first, 'fixtures/incident-checkout.script.json');
    await expect(page.getByTestId('entity-chip').first()).toBeVisible({ timeout: 30_000 });

    await page.getByRole('button', { name: /close meeting/i }).click();
    // Closure runs through a redis stream, so the document appears a moment later.
    await expect(page.getByRole('button', { name: /open post-mortem/i })).toBeVisible({
      timeout: 60_000,
    });

    // Second call: the same failure, different words.
    const second = seed();
    await page.goto(`/?meeting=${second}`);
    await fetch(`${API_URL}/api/meetings/${second}/consume`, { method: 'POST' });
    replay(second, 'fixtures/incident-followup.script.json');

    const ours = page.getByTestId('match-provenance').filter({ hasText: 'Ours' });
    await expect(ours.first()).toBeVisible({ timeout: 60_000 });
  });
});

test.describe('documents', () => {
  test('an uploaded policy is cited when the team asks about it', async ({ page }) => {
    const { readFileSync } = await import('node:fs');
    const orgId = execFileSync(process.execPath, ['scripts/seed-demo-meeting.mjs', '--org-only'], { encoding: 'utf8', cwd: ROOT })
      .trim()
      .split('\n')
      .pop()!
      .trim();
    const body = readFileSync(resolve(ROOT, 'fixtures/docs/data-policy.md'));
    const up = await fetch(`${API_URL}/api/documents?name=data-policy.md&orgId=${orgId}`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body,
    });
    expect([200, 201]).toContain(up.status);

    const ask = await fetch(`${API_URL}/api/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orgId, question: 'How long do we keep application logs?' }),
    });
    const answer = (await ask.json()) as { citations: Array<{ title: string; source: string }> };
    expect(answer.citations.some((c) => c.source === 'DOCUMENT' && c.title.startsWith('data-policy.md'))).toBe(true);

    await page.goto(`/?graph=1&org=${orgId}`);
    await expect(page.getByRole('img', { name: 'Knowledge graph' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'document: data-policy.md' })).toBeVisible();
  });
});
