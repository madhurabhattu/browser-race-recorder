import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { test } from 'node:test';
import { launchBrowser } from '../src/browser.ts';
import { startCapture } from '../src/capture.ts';
import { exportTest } from '../src/export.ts';
import { replay } from '../src/replay.ts';
import type { Scenario } from '../src/scenario.ts';

async function serve(html: string, api: (path: string) => unknown = () => ({ ok: true })) {
  const server: Server = createServer((request, response) => {
    if (request.url?.startsWith('/api/')) {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(api(request.url)));
    } else {
      response.setHeader('content-type', 'text/html');
      response.end(html);
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address === 'object');
  return { server, origin: `http://127.0.0.1:${address.port}` };
}

const simpleScenario = (page: string, requests: Scenario['requests'], actionTestId = 'start'): Scenario => ({
  version: 1, page, routes: ['/api/*'],
  actions: [{ at: 1, kind: 'click', locator: { testId: actionTestId } }],
  requests, completion: { event: 'race:handled' },
  assertion: { locator: { testId: 'result' }, text: 'done' },
});

test('replay handles a later dependent request issued after the first response', async () => {
  const app = await serve(`<!doctype html><button data-testid="start">Start</button><output data-testid="result">waiting</output>
    <script>
      const output = document.querySelector('output');
      document.querySelector('button').onclick = async () => {
        const first = await (await fetch('/api/first')).json();
        document.dispatchEvent(new CustomEvent('race:handled', { detail: { path: '/api/first' } }));
        const second = await (await fetch('/api/second')).json();
        output.textContent = first.value + second.value;
        document.dispatchEvent(new CustomEvent('race:handled', { detail: { path: '/api/second' } }));
      };
    </script>`);
  const browser = await launchBrowser(true);
  try {
    const scenario = simpleScenario('/', [
      { id: 'first', path: '/api/first', occurrence: 1, issued: 1, received: 2, status: 200, body: { value: '' } },
      { id: 'second', path: '/api/second', occurrence: 1, issued: 3, received: 4, status: 200, body: { value: 'done' } },
    ]);
    const result = await replay(browser, app.origin, scenario, ['first', 'second'], 700);
    assert.equal(result.outcome, 'pass', result.diagnostic);
    assert.deepEqual(result.timeline.filter(item => item.phase === 'handled').map(item => item.id), ['first', 'second']);
  } finally {
    await browser.close();
    await new Promise<void>(resolve => app.server.close(() => resolve()));
  }
});

test('missing action locator and missing completion event are inconclusive', async () => {
  const app = await serve(`<!doctype html><button data-testid="start">Start</button><output data-testid="result">waiting</output>
    <script>document.querySelector('button').onclick = async () => {
      await fetch('/api/slow');
      document.dispatchEvent(new CustomEvent('some-other-event', { detail: { path: '/api/slow' } }));
    };</script>`);
  const browser = await launchBrowser(true);
  try {
    const fixture = [{ id: 'slow', path: '/api/slow', occurrence: 1, issued: 2, received: 3, status: 200, body: {} }];
    const missingLocator = simpleScenario('/', fixture, 'does-not-exist');
    const noLocator = await replay(browser, app.origin, missingLocator, ['slow'], 250);
    assert.equal(noLocator.outcome, 'inconclusive');

    const noEvent = simpleScenario('/', fixture);
    const noCompletion = await replay(browser, app.origin, noEvent, ['slow'], 250);
    assert.equal(noCompletion.outcome, 'inconclusive');
    assert.match(noCompletion.diagnostic ?? '', /confirm|handling/i);
  } finally {
    await browser.close();
    await new Promise<void>(resolve => app.server.close(() => resolve()));
  }
});

test('capture preserves repeated GET occurrences and excludes password contents', async () => {
  const app = await serve(`<!doctype html><input data-testid="secret" type="password"><button data-testid="load">Load</button>
    <output data-testid="result">waiting</output><script>
      const output = document.querySelector('output');
      document.querySelector('button').onclick = async () => {
        await fetch('/api/item?q=1', { headers: { authorization: 'Bearer synthetic-header-marker' } });
        await fetch('/api/item?q=1');
        output.textContent = 'done';
      };
    </script>`, () => ({ detail: 'safe' }));
  const browser = await launchBrowser(true);
  try {
    const capture = await startCapture(browser, app.origin + '/', ['/api/*']);
    await capture.page.getByTestId('secret').fill('do-not-record-this');
    await capture.page.getByTestId('load').click();
    await capture.page.getByTestId('result').getByText('done').waitFor({ timeout: 2000 }).catch(async () => {
      await capture.page.waitForFunction(() => document.querySelector('output')?.textContent === 'done');
    });
    const scenario = await capture.finish({ locator: { testId: 'result' }, text: 'done' }, 'race:handled');
    assert.deepEqual(scenario.requests.map(request => [request.path, request.occurrence]), [
      ['/api/item?q=1', 1], ['/api/item?q=1', 2],
    ]);
    const artifact = JSON.stringify(scenario) + exportTest(scenario, scenario.requests.map(request => request.id));
    assert.doesNotMatch(artifact, /do-not-record-this|synthetic-header-marker/i);
    assert.equal(scenario.actions.some(action => action.kind === 'fill' && action.value.includes('do-not-record-this')), false);
    await capture.close();
  } finally {
    await browser.close();
    await new Promise<void>(resolve => app.server.close(() => resolve()));
  }
});
