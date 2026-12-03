// Accounts, end to end (spec 2026-12-02 §Testing, stage 1 part). Needs an api WITH auth
// and a web build pointed at it, so it skips unless ACCOUNTS_WEB_URL is set. PowerShell,
// from E:\clausetrace-ai, after `docker compose up -d` and
// `pnpm -r --filter "./packages/*" --filter "./apps/*" build`:
//
//   terminal 1: $env:AUTH_JWT_SECRET='e2e-accounts-secret-0123456789abcdef'; $env:PORT='8081'; $env:WEB_URL='http://localhost:5174'; node apps/api/dist/index.js
//   terminal 2: $env:VITE_API_URL='http://localhost:8081'; pnpm --filter @clausetrace/web exec vite --port 5174 --strictPort
//   terminal 3: $env:ACCOUNTS_WEB_URL='http://localhost:5174'; pnpm --filter @clausetrace/e2e exec playwright test accounts.spec.ts
//
// The api and this spec use the same DATABASE_URL (default: localhost:5433/clausetrace_test).
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const WEB = process.env.ACCOUNTS_WEB_URL;
const stamp = Date.now();
const TEAM = `E2E Team ${stamp}`;
const OWNER_EMAIL = `owner-${stamp}@e2e.test`;
const MATE_EMAIL = `mate-${stamp}@e2e.test`;
const PASSWORD = 'correct-horse-battery';

test.describe.serial('accounts', () => {
  test.skip(!WEB, 'set ACCOUNTS_WEB_URL: see the header of this file');

  test('owner sets a password, signs in, invites; the teammate accepts and sees the team', async ({ browser }) => {
    const out = execFileSync(process.execPath, ['scripts/create-owner.mjs', OWNER_EMAIL, TEAM], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, WEB_URL: WEB, PUBLIC_URL: WEB },
    });
    const setPasswordLink = /Link:\s+(\S+)/.exec(out)?.[1];
    expect(setPasswordLink).toBeDefined();

    // The root Owner's one-time link.
    const owner = await (await browser.newContext()).newPage();
    await owner.goto(setPasswordLink!);
    await expect(owner.getByRole('heading', { name: `Set your password for ${TEAM}` })).toBeVisible();
    await owner.getByLabel('Your name').fill('Olive Owner');
    await owner.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await owner.getByLabel('Confirm password').fill(PASSWORD);
    await owner.getByRole('button', { name: 'Set password' }).click();
    await expect(owner.getByRole('link', { name: 'My profile' })).toContainText('Olive Owner');

    // Out, and back in through the sign-in page.
    await owner.getByRole('link', { name: 'My profile' }).click();
    await owner.getByRole('button', { name: 'Sign out' }).click();
    await expect(owner.getByRole('heading', { name: 'Sign in to ClauseTrace' })).toBeVisible();
    await owner.getByLabel('Email').fill(OWNER_EMAIL);
    await owner.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await owner.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(owner.getByRole('link', { name: 'My profile' })).toContainText(`Owner · ${TEAM}`);

    // Invite a Member.
    await owner.getByRole('link', { name: 'Team', exact: true }).click();
    await owner.getByLabel('Invite email').fill(MATE_EMAIL);
    await owner.getByLabel('Invite role').selectOption('member');
    await owner.getByRole('button', { name: 'Create invite link' }).click();
    const inviteLink = (await owner.getByTestId('invite-link').textContent())?.trim();
    expect(inviteLink).toContain('#invite=');

    // The teammate, in a browser of their own.
    const mate = await (await browser.newContext()).newPage();
    await mate.goto(inviteLink!);
    await expect(mate.getByRole('heading', { name: `Join ${TEAM}` })).toBeVisible();
    await mate.getByLabel('Your name').fill('Mo Mate');
    await mate.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await mate.getByLabel('Confirm password').fill(PASSWORD);
    await mate.getByRole('button', { name: 'Join team' }).click();
    const mateProfile = mate.getByRole('link', { name: 'My profile' });
    await expect(mateProfile).toContainText('Mo Mate');
    await expect(mateProfile).toContainText(`Member · ${TEAM}`);
    await expect(mate.getByRole('link', { name: 'Team', exact: true })).toHaveCount(0);

    // The Owner sees the new member on the Team page.
    await owner.reload();
    await expect(owner.getByText(MATE_EMAIL)).toBeVisible();

    // The invite was single-use.
    const again = await (await browser.newContext()).newPage();
    await again.goto(inviteLink!);
    await expect(again.getByRole('heading', { name: 'This link no longer works' })).toBeVisible();
  });
});
