export type AriaRole = Parameters<import('playwright').Page['getByRole']>[0];

export type LocatorSpec =
  | { testId: string }
  | { role: AriaRole; name: string };

export type Action = { locator: LocatorSpec; at: number } &
  ({ kind: 'click' } | { kind: 'fill'; value: string });

export interface RequestFixture {
  id: string;
  path: string;
  occurrence: number;
  issued: number;
  received: number;
  status: number;
  body: unknown;
}

export interface Scenario {
  version: 1;
  page: string;
  routes: string[];
  actions: Action[];
  requests: RequestFixture[];
  completion: { event: string };
  assertion: { locator: LocatorSpec; text: string };
}

export type Outcome = 'pass' | 'assertion-failed' | 'inconclusive';
export interface ReplayResult {
  outcome: Outcome;
  order: string[];
  observed?: string;
  diagnostic?: string;
  timeline: { id: string; phase: 'gated' | 'released' | 'handled' }[];
}

export interface Exploration {
  baseline: ReplayResult;
  tried: ReplayResult[];
  failure?: ReplayResult;
  confirmation?: ReplayResult;
}

export function locatorFor(page: import('playwright').Page, spec: LocatorSpec) {
  return 'testId' in spec ? page.getByTestId(spec.testId) :
    page.getByRole(spec.role, { name: spec.name, exact: true });
}

export function matchesRoute(routes: string[], path: string) {
  const pathname = path.split('?')[0];
  return routes.some(route => route.endsWith('*') ?
    path.startsWith(route.slice(0, -1)) : path === route || pathname === route);
}

export function baselineOrder(scenario: Scenario) {
  return [...scenario.requests].sort((a, b) => a.received - b.received).map(item => item.id);
}

export function schedule(scenario: Scenario, order: string[]) {
  const slots = [...scenario.requests].sort((a, b) => a.received - b.received);
  const byId = new Map(slots.map(item => [item.id, item]));
  if (order.length !== slots.length || new Set(order).size !== slots.length ||
      order.some(id => !byId.has(id))) throw new Error('Response order must contain each recorded request once.');
  return [
    ...scenario.actions.map(action => ({ at: action.at, action })),
    ...slots.map((slot, index) => ({ at: slot.received, response: byId.get(order[index])! })),
  ].sort((a, b) => a.at - b.at);
}
