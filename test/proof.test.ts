import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { chromium, type Route } from 'playwright';

test('a late refresh overwrites the selected run only in the buggy dashboard', async () => {
  const fixture = await readFile(new URL('../demo/proof.html', import.meta.url));
  const server = createServer((_request, response) => {
    response.setHeader('content-type', 'text/html');
    response.end(fixture);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address === 'object');
  try {
    for (const [fixed, order, expected] of [
      [false, ['A', 'B'], 'Run B'],
      [false, ['B', 'A'], 'Run A'],
      [true, ['B', 'A'], 'Run B'],
      [true, ['A', 'B'], 'Run B'],
    ] as const) {
      const browser = await chromium.launch({
        args: process.env.RACE_SINGLE_PROCESS ? ['--single-process', '--disable-gpu'] : [],
      });
      try {
        const page = await browser.newPage();
        await page.addInitScript(() => {
          const handled: string[] = [];
          Object.assign(window, { handled });
          document.addEventListener('race:handled', event => {
            handled.push((event as CustomEvent).detail.path);
          });
        });
        const gates = new Map<string, Route>();
        await page.route('**/api/runs/*', route => {
          gates.set(new URL(route.request().url()).pathname, route);
        });
        await page.goto('http://127.0.0.1:' + address.port + '/' + (fixed ? '?fixed' : ''));
        await page.getByTestId('refresh').click({ timeout: 2000 });
        await page.getByTestId('switch').click({ timeout: 2000 });
        for (const run of order) {
          const path = '/api/runs/' + run;
          const deadline = Date.now() + 2000;
          while (!gates.has(path) && Date.now() < deadline) {
            await new Promise(resolve => setImmediate(resolve));
          }
          const gate = gates.get(path);
          assert(gate, 'request reached gate: ' + path);
          await gate.fulfill({ json: { detail: 'Run ' + run } });
          await page.waitForFunction(path => Reflect.get(window, 'handled').includes(path), path, { timeout: 2000 });
        }
        assert.equal(await page.getByTestId('detail').textContent(), expected);
      } finally {
        await browser.close();
      }
    }
  } finally {
    server.close();
  }
});
