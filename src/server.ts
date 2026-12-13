import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { launchBrowser } from './browser.ts';
import { startCapture } from './capture.ts';
import { explore } from './replay.ts';
import { minimize } from './minimize.ts';
import { exportTest } from './export.ts';
import { locatorFor, type Exploration, type Scenario } from './scenario.ts';

const files: Record<string, [string, string]> = {
  '/': ['ui/index.html', 'text/html'],
  '/app.js': ['ui/app.js', 'text/javascript'],
  '/style.css': ['ui/style.css', 'text/css'],
  '/demo': ['demo/index.html', 'text/html'],
  '/search': ['demo/search.html', 'text/html'],
};

export function loopback(input: string) {
  const url = new URL(input);
  if (!['http:', 'https:'].includes(url.protocol) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.username || url.password) {
    throw new Error('Enter an HTTP or HTTPS URL on localhost.');
  }
  return url;
}

function send(res: ServerResponse, value: unknown, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
}

async function readBody(req: IncomingMessage) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 32_768) throw new Error('Control request is too large.');
  }
  return raw ? JSON.parse(raw) : {};
}

export function recorderServer() {
  let active: Awaited<ReturnType<typeof startCapture>> | undefined;
  let recordingBrowser: Awaited<ReturnType<typeof launchBrowser>> | undefined;
  let scenario: Scenario | undefined;
  let target: string | undefined;
  let exploration: Exploration | undefined;
  let selected: { scenario: Scenario; order: string[]; origin: string } | undefined;
  let busy = false;

  async function stop() {
    try {
      await active?.close();
    } finally {
      active = undefined;
      await recordingBrowser?.close();
      recordingBrowser = undefined;
    }
  }

  async function save(captured: Scenario) {
    await mkdir('.recordings', { recursive: true, mode: 0o700 });
    await writeFile('.recordings/' + randomUUID() + '.json', JSON.stringify(captured, null, 2), { mode: 0o600 });
    scenario = captured;
  }

  const server = createServer(async (req, res) => {
    try {
      const host = req.headers.host;
      if (!host) throw new Error('Invalid host.');
      loopback('http://' + host);
      const url = new URL(req.url ?? '/', 'http://' + host);
      if (url.host !== host) throw new Error('Invalid request URL.');
      if (req.method === 'GET') {
        const asset = files[url.pathname];
        if (asset) {
          const bytes = await readFile(new URL('../' + asset[0], import.meta.url));
          res.writeHead(200, { 'content-type': asset[1] + '; charset=utf-8', 'cache-control': 'no-store' });
          return res.end(bytes);
        }
        const run = /^\/api\/runs\/([AB])$/.exec(url.pathname)?.[1];
        if (run) {
          await delay(run === 'A' ? 3000 : 3400);
          return send(res, { detail: 'Run ' + run });
        }
        const query = url.searchParams.get('q');
        if (url.pathname === '/api/search' && query !== null) {
          await delay(query === 'old' ? 3000 : 3400);
          return send(res, { detail: 'Results for ' + query, query });
        }
        return send(res, { error: 'Route not found.' }, 404);
      }
      if (req.method !== 'POST' || !url.pathname.startsWith('/control/')) {
        return send(res, { error: 'Route not found.' }, 404);
      }
      if (req.headers.origin && req.headers.origin !== url.origin) {
        return send(res, { error: 'Control request must come from this recorder.' }, 403);
      }
      if (busy) return send(res, { error: 'A recorder operation is already running.' }, 409);
      busy = true;
      try {
        const body = await readBody(req);
        switch (url.pathname) {
          case '/control/stop':
            await stop();
            return send(res, { ok: true });
          case '/control/start': {
            const destination = loopback(body.target).href;
            if (!Array.isArray(body.routes) || !body.routes.length ||
                !body.routes.every((route: unknown) => typeof route === 'string' && /^\/(?!\/)[^\r\n]+$/.test(route))) {
              throw new Error('Enter at least one origin-relative API route.');
            }
            await stop();
            recordingBrowser = await launchBrowser(Boolean(process.env.RACE_HEADLESS));
            try {
              active = await startCapture(recordingBrowser, destination, body.routes);
            } catch (error) {
              await stop();
              throw error;
            }
            target = destination;
            scenario = exploration = selected = undefined;
            return send(res, { ok: true });
          }
          case '/control/example': {
            await stop();
            const search = body.fixture === 'search';
            const example = new URL((search ? '/search' : '/demo') + (body.fixed ? '?fixed' : ''), url.origin).href;
            const browser = await launchBrowser(true);
            try {
              const capture = await startCapture(browser, example, search ? ['/api/search'] : ['/api/runs/*']);
              const page = capture.page;
              const click = (id: string) => page.getByTestId(id).click({ timeout: 2000 });
              const response = page.waitForResponse(item =>
                search ? new URL(item.url()).searchParams.get('q') === 'new' :
                  new URL(item.url()).pathname === '/api/runs/B', { timeout: 8000 });
              void response.catch(() => {});
              if (search) {
                await page.getByTestId('query').fill('old');
                await click('submit');
                await page.getByTestId('query').fill('new');
                await click('submit');
              } else {
                await click('redundant');
                await click('refresh');
                await click('switch');
              }
              await response;
              const assertion = search ? { locator: { testId: 'results' }, text: 'Results for new' } :
                { locator: { testId: 'detail' }, text: 'Run B' };
              await page.waitForFunction(({ locator, text }) =>
                document.querySelector('[data-testid="' + locator.testId + '"]')?.textContent?.trim() === text,
                assertion, { timeout: 2000 });
              await save(await capture.finish(assertion, 'race:handled'));
              target = example;
              exploration = selected = undefined;
              await capture.close();
              return send(res, { scenario });
            } finally {
              await browser.close();
            }
          }
          case '/control/preview': {
            if (!active) throw new Error('Start recording first.');
            const locator = locatorFor(active.page, body.locator);
            if (await locator.count() !== 1 || !await locator.isVisible()) {
              throw new Error('The locator must match one visible element.');
            }
            return send(res, { text: (await locator.innerText({ timeout: 2000 })).trim() });
          }
          case '/control/finish': {
            if (!active) throw new Error('Start recording first.');
            if (typeof body.assertion?.text !== 'string' || !body.assertion.locator ||
                typeof body.event !== 'string' || !body.event.trim()) {
              throw new Error('Set a locator, expected text and completion event.');
            }
            const captured = await active.finish(body.assertion, body.event);
            await save(captured);
            await stop();
            return send(res, { scenario });
          }
          case '/control/explore': {
            if (!scenario || !target) throw new Error('Save a recording first.');
            const destination = loopback(body.target ?? target);
            const replayScenario = body.target ? { ...scenario, page: destination.pathname + destination.search } : scenario;
            const browser = await launchBrowser(true);
            try {
              const result = await explore(browser, destination.origin, replayScenario, body.budget);
              exploration = result;
              const failure = result.confirmation;
              selected = failure?.outcome === 'assertion-failed' && failure.observed === result.failure?.observed ?
                { scenario: replayScenario, order: failure.order, origin: destination.origin } : undefined;
              return send(res, { exploration });
            } finally {
              await browser.close();
            }
          }
          case '/control/minimize': {
            if (!selected || !target || !exploration?.confirmation ||
                exploration.confirmation.observed === undefined) throw new Error('Explore and confirm a failure first.');
            const browser = await launchBrowser(true);
            try {
              const reduction = await minimize(browser, selected.origin, selected.scenario, selected.order,
                exploration.confirmation.observed, body.budget);
              selected = { ...selected, scenario: reduction.scenario };
              return send(res, { reduction });
            } finally {
              await browser.close();
            }
          }
          case '/control/export':
            if (!selected) throw new Error('Explore and confirm a failure first.');
            return send(res, { source: exportTest(selected.scenario, selected.order) });
          default:
            return send(res, { error: 'Control route not found.' }, 404);
        }
      } finally {
        busy = false;
      }
    } catch (error) {
      if (!res.headersSent) send(res, { error: error instanceof Error ? error.message : 'Recorder operation failed.' }, 400);
      else res.end();
    }
  });
  server.on('close', () => { void stop().catch(() => {}); });
  return server;
}
