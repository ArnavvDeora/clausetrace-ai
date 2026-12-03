// Tasks, end to end (spec 2026-12-02 §Testing): owner signs in → invites → teammate
// accepts → meeting replay creates tasks → teammate sees My tasks. Same api/web setup as
// accounts.spec.ts (see its header); skips unless ACCOUNTS_WEB_URL is set.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const WEB = process.env.ACCOUNTS_WEB_URL;
const stamp = Date.now();
const TEAM = `E2E Tasks ${stamp}`;
const OWNER_EMAIL = `owner-tasks-${stamp}@e2e.test`;
const MATE_EMAIL = `mira-${stamp}@e2e.test`;
const PASSWORD = 'correct-horse-battery';

test.describe.serial('tasks', () => {
  test.skip(!WEB, 'set ACCOUNTS_WEB_URL: see the header of accounts.spec.ts');

  test('a replayed meeting gives the teammate their task, once, under My tasks', async ({ browser }) => {
    const out = execFileSync(process.execPath, ['scripts/create-owner.mjs', OWNER_EMAIL, TEAM], {
      cwd: ROOT, encoding: 'utf8', env: { ...process.env, WEB_URL: WEB, PUBLIC_URL: WEB },
    });
    const owner = await (await browser.newContext()).newPage();
    await owner.goto(/Link:\s+(\S+)/.exec(out)![1]!);
    await owner.getByLabel('Your name').fill('Olive Owner');
    await owner.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await owner.getByLabel('Confirm password').fill(PASSWORD);
    await owner.getByRole('button', { name: 'Set password' }).click();
    await expect(owner.getByRole('link', { name: 'My profile' })).toContainText('Olive Owner');

    await owner.getByRole('link', { name: 'Team', exact: true }).click();
    await owner.getByLabel('Invite email').fill(MATE_EMAIL);
    await owner.getByLabel('Invite role').selectOption('member');
    await owner.getByRole('button', { name: 'Create invite link' }).click();
    const inviteLink = (await owner.getByTestId('invite-link').textContent())!.trim();

    const mate = await (await browser.newContext()).newPage();
    await mate.goto(inviteLink);
    await mate.getByLabel('Your name').fill('Mira Mate');
    await mate.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await mate.getByLabel('Confirm password').fill(PASSWORD);
    await mate.getByRole('button', { name: 'Join team' }).click();
    await expect(mate.getByRole('link', { name: 'My profile' })).toContainText('Mira Mate');

    const replay = execFileSync(
      process.execPath,
      ['scripts/replay-notes.mjs', '--email', OWNER_EMAIL, 'fixtures/tasks-replay.notes.json', '--close'],
      { cwd: ROOT, encoding: 'utf8' },
    );
    expect(replay).toMatch(/Meeting: [0-9a-f-]{36}/);

    await mate.getByRole('link', { name: 'Tasks' }).click();
    await expect(mate.getByRole('tab', { name: 'My tasks' })).toHaveAttribute('aria-selected', 'true');
    // One task across the original and the reworded bullet, with the newest wording.
    await expect(mate.getByRole('listitem', { name: 'Draft the rollout checklist for the launch' })).toHaveCount(1);
    await expect(mate.getByRole('listitem', { name: 'Mira to draft the rollout checklist' })).toHaveCount(0);
    await mate.getByRole('tab', { name: 'Unassigned' }).click();
    await expect(mate.getByRole('listitem', { name: 'Ask legal about the DPA' })).toBeVisible();

    // The teammate marks it done; the owner's Team tasks shows it done.
    await mate.getByRole('tab', { name: 'My tasks' }).click();
    await mate.getByLabel('Status of Draft the rollout checklist for the launch').selectOption('done');
    await owner.getByRole('link', { name: 'Tasks' }).click();
    await owner.getByRole('tab', { name: 'Team tasks' }).click();
    await expect(owner.getByLabel('Status of Draft the rollout checklist for the launch')).toHaveValue('done');
  });
});
