import type { Browser, Page, Request, Response } from 'playwright';
import type { Action, AriaRole, LocatorSpec, RequestFixture, Scenario } from './scenario.ts';
import { locatorFor, matchesRoute } from './scenario.ts';

/** Record a user's supported interactions and matching JSON GET requests. */
export async function startCapture(browser: Browser, target: string, routes: string[]): Promise<{
  page: Page;
  finish(assertion: Scenario['assertion'], event: string): Promise<Scenario>;
  close(): Promise<void>;
}> {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  const location = new URL(target);
  const origin = location.origin;
  const actions: Action[] = [];
  const requests: RequestFixture[] = [];
  const requestByObject = new WeakMap<Request, RequestFixture>();
  const occurrences = new Map<string, number>();
  const diagnostics: string[] = [];
  const responseWork: Promise<void>[] = [];
  let sequence = 0;
  let stopped = false;

  const pathOf = (urlText: string): string | undefined => {
    try {
      const url = new URL(urlText);
      return url.origin === origin ? `${url.pathname}${url.search}` : undefined;
    } catch { return undefined; }
  };

  const onRequest = (request: Request) => {
    if (stopped || request.method() !== 'GET') return;
    const path = pathOf(request.url());
    if (!path || !matchesRoute(routes, path)) return;
    const occurrence = (occurrences.get(path) ?? 0) + 1;
    occurrences.set(path, occurrence);
    const fixture: RequestFixture = {
      id: `request-${requests.length + 1}`, path, occurrence,
      issued: ++sequence, received: 0, status: 0, body: null,
    };
    requests.push(fixture);
    requestByObject.set(request, fixture);
  };
  const onResponse = (response: Response) => {
    const work = (async () => {
    const fixture = requestByObject.get(response.request());
    if (!fixture || stopped) return;
    fixture.received = ++sequence;
    fixture.status = response.status();
    try {
      const contentType = response.headers()['content-type'] ?? '';
      if (!contentType.toLowerCase().match(/(?:\/|\+)json\b/)) {
        diagnostics.push('A selected response did not contain JSON: ' + fixture.path);
        return;
      }
      fixture.body = await response.json();
    } catch (error) { diagnostics.push(`Could not read JSON for ${fixture.path}: ${String(error)}`); }
    })();
    responseWork.push(work);
  };
  page.on('request', onRequest);
  page.on('response', onResponse);

  await page.addInitScript(() => {
    const accessibleName = (el: Element): string => {
      const aria = el.getAttribute('aria-label');
      if (aria) return aria.trim();
      const labelled = el.getAttribute('aria-labelledby');
      if (labelled) return labelled.split(/\s+/).map(id => document.getElementById(id)?.textContent?.trim() ?? '').filter(Boolean).join(' ');
      if (el instanceof HTMLInputElement && el.labels?.length) return Array.from(el.labels).map(x => x.textContent?.trim() ?? '').join(' ').trim();
      return (el.textContent ?? '').trim().replace(/\s+/g, ' ');
    };
    const roleFor = (el: Element): string => {
      const explicit = el.getAttribute('role');
      if (explicit) return explicit.split(/\s+/)[0];
      const tag = el.tagName.toLowerCase();
      if (tag === 'button') return 'button';
      if (tag === 'a' && el.hasAttribute('href')) return 'link';
      if (tag === 'textarea') return 'textbox';
      if (tag === 'select') return el.hasAttribute('multiple') ? 'listbox' : 'combobox';
      if (tag === 'input') {
        const type = (el.getAttribute('type') ?? 'text').toLowerCase();
        if (type === 'password' || type === 'hidden' || ['submit','button','reset','image','file'].includes(type)) return '';
        if (['checkbox','radio'].includes(type)) return type;
        if (type === 'search') return 'searchbox';
        return 'textbox';
      }
      return '';
    };
    const capture = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const el = target.closest('button,a,input,textarea,select,[role],[contenteditable="true"]');
      if (!el || el instanceof HTMLInputElement && el.type === 'password') return;
      const tag = el.tagName.toLowerCase();
      const kind = event.type === 'click' ? 'click' : 'fill';
      if (kind === 'click' && !['button','a','input'].includes(tag) && !el.hasAttribute('role')) return;
      if (kind === 'fill' && !(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement  || el.getAttribute('contenteditable') === 'true')) return;
      if (kind === 'fill' && el instanceof HTMLInputElement && !['text','search','email','url','tel','number'].includes(el.type)) return;
      const role = roleFor(el), name = accessibleName(el);
      if (!el.hasAttribute('data-testid') && (!role || !name)) {
        window.dispatchEvent(new CustomEvent('capture-unsupported', { detail: `${kind}: element lacks a unique test id or accessible role/name` }));
        return;
      }
      const detail = { kind, value: kind === 'fill' ? (el as HTMLInputElement).value : undefined,
        testId: el.getAttribute('data-testid'), role, name };
      window.dispatchEvent(new CustomEvent('capture-action', { detail }));
    };
    document.addEventListener('click', capture, true);
    document.addEventListener('input', capture, true);
  });
  await page.exposeFunction('__captureAction', async (kind: string, value: string | undefined, testId: string | null, role: string | null, name: string | null) => {
    if (stopped) return;
    const at = ++sequence;
    const locator: LocatorSpec | undefined = testId ? { testId } :
      role && name ? { role: role as AriaRole, name } : undefined;
    if (!locator) { diagnostics.push(`Unsupported ${kind}: no stable locator`); return; }
    const count = await locatorFor(page, locator).count();
    if (count !== 1) { diagnostics.push(`Unsupported ${kind}: locator matched ${count} elements`); return; }
    if (kind === 'click') actions.push({ at, locator, kind });
    else if (kind === 'fill') actions.push({ at, locator, kind, value: value ?? '' });
  });
  await page.exposeFunction('__captureUnsupported', (message: string) => { if (!stopped) diagnostics.push(message); });
  await page.addInitScript(() => {
    window.addEventListener('capture-action', (ev: Event) => {
      const e = ev as CustomEvent;
      void (window as any).__captureAction(e.detail.kind, e.detail.value, e.detail.testId, e.detail.role, e.detail.name);
    });
    window.addEventListener('capture-unsupported', (ev: Event) => void (window as any).__captureUnsupported((ev as CustomEvent).detail));
  });

  try {
    await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 5000 });
    if (new URL(page.url()).origin !== origin) throw new Error('Recording redirected away from the selected origin.');
  } catch (error) {
    await context.close();
    throw error;
  }
  return {
    page,
    async finish(assertion, event) {
      const assertionCount = await locatorFor(page, assertion.locator).count();
      if (assertionCount !== 1) throw new Error(`Assertion locator must match exactly one element; matched ${assertionCount}`);
      const finalText = (await locatorFor(page, assertion.locator).innerText()).trim();
      if (assertion.text !== finalText) throw new Error(`Assertion text mismatch: expected ${JSON.stringify(assertion.text)}, got ${JSON.stringify(finalText)}`);
      await Promise.all(responseWork);
      if (!requests.length) throw new Error('No requests matched the selected API routes.');
      if (requests.some(fixture => !fixture.received)) throw new Error('Wait for the selected responses to finish.');
      if (diagnostics.length) throw new Error('Simplify the recording: ' + diagnostics.join('; '));
      stopped = true;
      return {
        version: 1, page: location.pathname + location.search, routes: [...routes],
        actions: actions.sort((a, b) => a.at - b.at), requests,
        completion: { event }, assertion,
      };
    },
    async close() { stopped = true; await context.close(); },
  };
}
