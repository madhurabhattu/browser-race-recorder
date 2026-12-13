import type { Browser } from 'playwright';
import { replay } from './replay.ts';
import type { Scenario } from './scenario.ts';

export async function minimize(
  browser: Browser, origin: string, scenario: Scenario, order: string[],
  staleText: string, budget = 30,
) {
  if (!Number.isInteger(budget) || budget < 0 || budget > 100) {
    throw new Error('Reduction budget must be an integer from 0 to 100.');
  }
  const started = performance.now();
  const baseline = [...scenario.requests].sort((a, b) => a.received - b.received).map(item => item.id);
  let best = scenario;
  let trials = 0;
  let chunk = Math.ceil(best.actions.length / 2);
  while (chunk > 0 && trials < budget) {
    let removed = false;
    for (let offset = 0; offset < best.actions.length && trials < budget; offset += chunk) {
      const actions = best.actions.filter((_, index) => index < offset || index >= offset + chunk);
      if (actions.length === best.actions.length) continue;
      const candidate = { ...best, actions };
      trials++;
      const adverse = await replay(browser, origin, candidate, order, 900);
      if (adverse.outcome !== 'assertion-failed' || adverse.observed !== staleText) continue;
      const control = await replay(browser, origin, candidate, baseline);
      if (control.outcome !== 'pass') continue;
      best = candidate;
      removed = true;
      break;
    }
    if (!removed) chunk = Math.floor(chunk / 2);
  }
  return {
    scenario: best,
    trials,
    originalActions: scenario.actions.length,
    finalActions: best.actions.length,
    elapsedMs: Math.round(performance.now() - started),
  };
}
