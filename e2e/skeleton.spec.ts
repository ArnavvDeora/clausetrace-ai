import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const API_URL = process.env.API_URL ?? 'http://localhost:8080';

/** Shared across both tests — test 2 reloads the page seeded by test 1. */
let incidentId = '';

test.describe.serial('walking skeleton', () => {
  test('a replayed WAV appears as live transcript in the browser', async ({ page }) => {
    incidentId = execFileSync(process.execPath, ['scripts/seed-demo-incident.mjs'], {
      encoding: 'utf8',
      cwd: ROOT,
    })
      .trim()
      .split('\n')
      .pop()!
      .trim();

    await page.goto(`/?incident=${incidentId}`);
    await expect(page.getByTestId('status-pill')).toContainText('Live');
    await expect(page.getByText(/no transcript yet/i)).toBeVisible();

    // The browser's incident:resync already started the API consumer; this is belt
    // and braces for a headless run where no client has subscribed yet.
    await fetch(`${API_URL}/api/incidents/${incidentId}/consume`, { method: 'POST' });

    // Run the built worker directly rather than via `pnpm --filter`, which would
    // set cwd to the package dir and break relative fixture paths. Paths are
    // absolute so the worker's own cwd is irrelevant.
    execFileSync(process.execPath, ['apps/ingest-worker/dist/index.js'], {
      cwd: ROOT,
      env: {
        ...process.env,
        INCIDENT_ID: incidentId,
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
    await page.goto(`/?incident=${incidentId}`);
    await expect(page.getByTestId('status-pill')).toContainText('Live');
    await expect(page.getByText('pg-primary connections are pinned at max')).toBeVisible({
      timeout: 30_000,
    });

    const texts = await page.getByTestId('segment-text').allTextContents();
    expect(texts.length).toBeGreaterThan(0);
    expect(new Set(texts).size).toBe(texts.length);
  });
});

// Deliberately outside the serial block and without an incident: the rail must
// render its empty states on their own, with no pipeline behind them.
test('renders the layout B rail alongside the transcript', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByLabel('Live transcript')).toBeVisible();
  await expect(page.getByLabel('Seen before')).toBeVisible();
  await expect(page.getByLabel('Entities')).toBeVisible();
  // Nothing has run extraction or retrieval yet, so both rail panels say so plainly
  // rather than rendering an empty box.
  await expect(page.getByText(/no similar incidents yet/i)).toBeVisible();
  await expect(page.getByText(/no entities yet/i)).toBeVisible();
});
