import { test, expect } from '@playwright/test';

const DATA = {
  "scenario": {
    "version": 1,
    "page": "/demo",
    "routes": [
      "/api/runs/*"
    ],
    "actions": [
      {
        "at": 2,
        "locator": {
          "testId": "refresh"
        },
        "kind": "click"
      },
      {
        "at": 4,
        "locator": {
          "testId": "switch"
        },
        "kind": "click"
      }
    ],
    "requests": [
      {
        "id": "request-1",
        "path": "/api/runs/A",
        "occurrence": 1,
        "issued": 3,
        "received": 6,
        "status": 200,
        "body": {
          "detail": "Run A"
        }
      },
      {
        "id": "request-2",
        "path": "/api/runs/B",
        "occurrence": 1,
        "issued": 5,
        "received": 7,
        "status": 200,
        "body": {
          "detail": "Run B"
        }
      }
    ],
    "completion": {
      "event": "race:handled"
    },
    "assertion": {
      "locator": {
        "testId": "detail"
      },
      "text": "Run B"
    }
  },
  "steps": [
    {
      "at": 2,
      "action": {
        "at": 2,
        "locator": {
          "testId": "refresh"
        },
        "kind": "click"
      }
    },
    {
      "at": 4,
      "action": {
        "at": 4,
        "locator": {
          "testId": "switch"
        },
        "kind": "click"
      }
    },
    {
      "at": 6,
      "response": {
        "id": "request-2",
        "path": "/api/runs/B",
        "occurrence": 1,
        "issued": 5,
        "received": 7,
        "status": 200,
        "body": {
          "detail": "Run B"
        }
      }
    },
    {
      "at": 7,
      "response": {
        "id": "request-1",
        "path": "/api/runs/A",
        "occurrence": 1,
        "issued": 3,
        "received": 6,
        "status": 200,
        "body": {
          "detail": "Run A"
        }
      }
    }
  ]
};
const { scenario, steps } = DATA;
const timeout = 3000;
const envArgs = process.env.RACE_SINGLE_PROCESS ? ['--single-process', '--disable-gpu'] : [];
test.use({ serviceWorkers: 'block', launchOptions: { args: envArgs } });
test.describe.configure({ retries: 0 });

function locatorFor(page, spec) {
  return 'testId' in spec ? page.getByTestId(spec.testId) : page.getByRole(spec.role, { name: spec.name, exact: true });
}

test('replay recorded browser race', async ({ page }) => {
  const base = new URL(process.env.TARGET_URL || 'http://127.0.0.1:4173');
  const target = process.env.TARGET_URL ? base.href : new URL(scenario.page, base).href;
  await page.addInitScript((eventName) => {
    const events = [];
    Object.assign(window, { __raceSeen: events });
    document.addEventListener(eventName, event => {
      const detail = event.detail || {};
      if (typeof detail.path === 'string') events.push({ path: detail.path, occurrence: detail.occurrence });
    });
  }, scenario.completion.event);

  const byPath = new Map();
  for (const fixture of scenario.requests) {
    const list = byPath.get(fixture.path) || [];
    list.push(fixture);
    byPath.set(fixture.path, list);
  }
  const counts = new Map();
  const pending = new Map();
  const waiters = new Map();
  let setupError = '';
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== base.origin || request.method() !== 'GET') return route.abort();
    const path = url.pathname + url.search;
    const matches = scenario.routes.some(pattern => pattern.endsWith('*') ?
      path.startsWith(pattern.slice(0, -1)) : path === pattern || url.pathname === pattern);
    if (!matches) return route.continue();
    const occurrence = (counts.get(path) || 0) + 1;
    counts.set(path, occurrence);
    const fixture = (byPath.get(path) || []).find(item => item.occurrence === occurrence);
    if (!fixture) {
      setupError = 'No authorized fixture for GET ' + path + ' occurrence ' + occurrence;
      await route.abort();
      return;
    }
    const key = path + '#' + occurrence;
    pending.set(key, { route, fixture });
    if (waiters.has(key)) waiters.get(key)();
  });

  const eventOccurs = async (path, occurrence) => {
    await page.waitForFunction(({ path, occurrence }) => {
      const events = window.__raceSeen;
        return events.filter(entry => entry.path === path).length >= occurrence;
    }, { path, occurrence }, { timeout });
  };
  const release = async fixture => {
    const key = fixture.path + '#' + fixture.occurrence;
    let entry = pending.get(key);
    if (!entry) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('request ' + key + ' did not reach its gate')), timeout);
        waiters.set(key, () => { clearTimeout(timer); resolve(); });
      });
      entry = pending.get(key);
    }
    if (!entry) throw new Error('request ' + key + ' was not gated');
    await entry.route.fulfill({ status: fixture.status, contentType: 'application/json', body: JSON.stringify(fixture.body) });
    pending.delete(key);
    await eventOccurs(fixture.path, fixture.occurrence);
  };

  await page.goto(target, { waitUntil: 'domcontentloaded', timeout });
  for (const step of steps) {
    if (setupError) throw new Error(setupError);
    if (step.action) {
      const locator = locatorFor(page, step.action.locator);
      if (step.action.kind === 'click') await locator.click({ timeout });
      else await locator.fill(step.action.value, { timeout });
    } else {
      await release(step.response);
    }
  }
  if (setupError) throw new Error(setupError);
  const assertion = locatorFor(page, scenario.assertion.locator);
  await expect(assertion).toBeVisible({ timeout });
  expect((await assertion.innerText()).trim()).toBe(scenario.assertion.text.trim());
});
