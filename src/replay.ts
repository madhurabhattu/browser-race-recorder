import type { Browser, Route } from 'playwright';
import { baselineOrder, locatorFor, matchesRoute, schedule } from './scenario.ts';
import type { Exploration, ReplayResult, Scenario } from './scenario.ts';

export async function replay(
  browser: Browser, origin: string, scenario: Scenario, order: string[], timeout = 2000,
): Promise<ReplayResult> {
  const timeline: ReplayResult['timeline'] = [];
  const context = await browser.newContext({ serviceWorkers: 'block' });
  try {
    const steps = schedule(scenario, order);
    const page = await context.newPage();
    const counts = new Map<string, number>();
    const gates = new Map<string, Route>();
    const listeners = new Map<string, (route: Route) => void>();
    let unexpected = '';
    await page.addInitScript(event => {
      const handled: string[] = [];
      Object.assign(window, { raceHandledForReplay: handled });
      document.addEventListener(event, received => {
        const path = (received as CustomEvent).detail?.path;
        if (typeof path === 'string') handled.push(path);
      });
    }, scenario.completion.event);
    await page.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      const path = url.pathname + url.search;
      if (url.origin !== origin) return route.abort();
      if (request.method() !== 'GET') return route.abort();
      if (!matchesRoute(scenario.routes, path)) return route.continue();
      const occurrence = (counts.get(path) ?? 0) + 1;
      counts.set(path, occurrence);
      const fixture = scenario.requests.find(item => item.path === path && item.occurrence === occurrence);
      if (!fixture) {
        unexpected = 'Unexpected request: ' + path + ' #' + occurrence;
        return route.abort();
      }
      gates.set(fixture.id, route);
      timeline.push({ id: fixture.id, phase: 'gated' });
      listeners.get(fixture.id)?.(route);
    });
    await page.goto(new URL(scenario.page, origin).href, { waitUntil: 'domcontentloaded', timeout });
    for (const step of steps) {
      if (unexpected) throw new Error(unexpected);
      if ('action' in step) {
        const action = step.action;
        const locator = locatorFor(page, action.locator);
        if (action.kind === 'click') await locator.click({ timeout });
        else await locator.fill(action.value, { timeout });
        continue;
      }
      const item = step.response;
      const gate = gates.get(item.id) ?? await new Promise<Route>((resolve, reject) => {
        const timer = setTimeout(() => {
          listeners.delete(item.id);
          reject(new Error('Request did not reach gate: ' + item.path + ' #' + item.occurrence));
        }, timeout);
        listeners.set(item.id, route => {
          clearTimeout(timer);
          listeners.delete(item.id);
          resolve(route);
        });
      });
      timeline.push({ id: item.id, phase: 'released' });
      await gate.fulfill({ status: item.status, json: item.body });
      await page.waitForFunction(({ path, occurrence }) => {
        const handled: string[] = Reflect.get(window, 'raceHandledForReplay');
        return handled.filter(value => value === path).length >= occurrence;
      }, item, { timeout }).catch(() => { throw new Error('App did not confirm handling: ' + item.path); });
      timeline.push({ id: item.id, phase: 'handled' });
    }
    if (unexpected) throw new Error(unexpected);
    const assertion = locatorFor(page, scenario.assertion.locator);
    if (await assertion.count() !== 1 || !await assertion.isVisible()) {
      throw new Error('Assertion target must be unique and visible after replay.');
    }
    const observed = (await assertion.innerText({ timeout })).trim();
    return {
      outcome: observed === scenario.assertion.text.trim() ? 'pass' : 'assertion-failed',
      order, observed, timeline,
    };
  } catch (error) {
    return { outcome: 'inconclusive', order, timeline, diagnostic: String(error) };
  } finally {
    await context.close();
  }
}

export async function explore(
  browser: Browser, origin: string, scenario: Scenario, budget = 20, timeout = 2000,
): Promise<Exploration> {
  if (!Number.isInteger(budget) || budget < 0 || budget > 100) {
    throw new Error('Exploration budget must be an integer from 0 to 100.');
  }
  const canonical = baselineOrder(scenario);
  const baseline = await replay(browser, origin, scenario, canonical, timeout);
  const tried: ReplayResult[] = [];
  if (baseline.outcome !== 'pass') return { baseline, tried };
  const byId = new Map(scenario.requests.map(item => [item.id, item]));
  const queue = [canonical];
  const seen = new Set([canonical.join(',')]);
  for (let next = 0; next < queue.length && tried.length < budget; next++) {
    const order = queue[next];
    for (let i = 0; i + 1 < order.length && tried.length < budget; i++) {
      const left = byId.get(order[i])!;
      const right = byId.get(order[i + 1])!;
      const slot = byId.get(canonical[i])!;
      if (left.path === right.path || left.issued > slot.received || right.issued > slot.received) continue;
      const candidate = [...order];
      [candidate[i], candidate[i + 1]] = [candidate[i + 1], candidate[i]];
      const key = candidate.join(',');
      if (seen.has(key)) continue;
      seen.add(key);
      const result = await replay(browser, origin, scenario, candidate, timeout);
      tried.push(result);
      if (result.outcome === 'inconclusive') continue;
      if (result.outcome === 'assertion-failed') {
        const confirmation = await replay(browser, origin, scenario, candidate, timeout);
        return { baseline, tried, failure: result, confirmation };
      }
      queue.push(candidate);
    }
  }
  return { baseline, tried };
}
