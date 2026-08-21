import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const id = execFileSync(process.execPath, ['scripts/seed-demo-incident.mjs'], { encoding: 'utf8', cwd: ROOT })
  .trim().split('\n').pop().trim();

const browser = await chromium.launch();
const page = await browser.newPage();
page.on('console', (m) => console.log('  console:', m.type(), m.text().slice(0, 180)));
page.on('pageerror', (e) => console.log('  pageerror:', e.message.slice(0, 180)));
page.on('websocket', (ws) => console.log('  ws opened:', ws.url().slice(0, 70)));

await page.goto(`http://localhost:5173/?incident=${id}`);
for (let i = 0; i < 6; i++) {
  const pill = await page.getByTestId('status-pill').textContent().catch(() => '(none)');
  console.log(`t+${i}s pill=${JSON.stringify(pill)}`);
  await page.waitForTimeout(1000);
}
await browser.close();
