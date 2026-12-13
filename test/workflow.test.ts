import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { launchBrowser } from '../src/browser.ts';
import { recorderServer } from '../src/server.ts';

test('recorder UI captures, explores, reduces and downloads a Playwright test', { timeout: 35_000 }, async () => {
  const server = recorderServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address === 'object');
  const browser = await launchBrowser(true);
  const context = await browser.newContext({ acceptDownloads: true });
  try {
    const page = await context.newPage();
    const origin = 'http://127.0.0.1:' + address.port;
    await page.goto(origin);
    await page.getByRole('button', { name: 'Auto-record dashboard' }).click();
    await page.getByText('3 actions captured. Expected text: Run B').waitFor({ timeout: 10000 });
    await page.getByRole('button', { name: 'Explore schedules' }).click();
    await page.getByText('Expected "Run B". Observed "Run A".').waitFor({ timeout: 10000 });
    const timeline = await page.locator('#failure').innerText();
    assert(timeline.indexOf('/api/runs/B · released') < timeline.indexOf('/api/runs/A · released'));
    await page.getByRole('button', { name: 'Minimize failure' }).click();
    await page.getByText(/3 → 2 actions/).waitFor({ timeout: 10000 });
    const download = page.waitForEvent('download', { timeout: 5000 });
    await page.getByRole('button', { name: /Export test/ }).click();
    const file = await download;
    assert.equal(file.suggestedFilename(), 'race-regression.spec.ts');
    const reader = await file.createReadStream();
    const chunks = [];
    for await (const chunk of reader) chunks.push(chunk);
    const source = Buffer.concat(chunks).toString('utf8');
    assert.match(source, /from '@playwright\/test'/);
    assert.doesNotMatch(source, /"testId": "redundant"/);

    await page.getByRole('button', { name: 'Auto-record search' }).click();
    await page.getByText(/actions captured\. Expected text: Results for new/).waitFor({ timeout: 10000 });
    await page.getByRole('button', { name: 'Explore schedules' }).click();
    await page.getByText('Expected "Results for new". Observed "Results for old".').waitFor({ timeout: 10000 });
    const searchDownload = page.waitForEvent('download', { timeout: 5000 });
    await page.getByRole('button', { name: /Export test/ }).click();
    assert.equal((await searchDownload).suggestedFilename(), 'race-regression.spec.ts');
  } finally {
    await context.close();
    await browser.close();
    server.close();
  }
});
