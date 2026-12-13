# Browser Race Recorder

Record a working browser interaction, try different orders for overlapping JSON responses, and download a standalone Playwright regression test when an order breaks the UI.

## Start locally

Use Node.js 24 or later.

```sh
npm ci
npx playwright install chromium
npm start
```

Open **http://127.0.0.1:4173**. The recorder uses Chromium and saves captures as versioned JSON files under `.recordings/`.

## 90-second demo

1. Select **Auto-record dashboard**. Chromium clicks the list view toggle, refreshes run A, and switches to run B while A's response is pending.
2. Select **Explore schedules**. The baseline releases A then B, leaving the detail panel on B. Reversing the responses leaves it on A. The second run of the reversed order confirms the result.
3. Select **Minimize failure**. The recorder removes the view-toggle click and verifies the baseline and failing assertion again.
4. Select **Export test**. Use the downloaded spec or the checked-in `examples/dashboard-race.spec.ts`. With the server running, execute the same file against both dashboard variants:

```sh
TARGET_URL=http://127.0.0.1:4173/demo npx playwright test examples/dashboard-race.spec.ts --retries=0
TARGET_URL='http://127.0.0.1:4173/demo?fixed' npx playwright test examples/dashboard-race.spec.ts --retries=0
```

The buggy dashboard fails at the final text assertion. The fixed dashboard uses a generation counter to discard a response if the user has made a newer selection.

Select **Auto-record search** for a second example. The engine finds the same class of bug when the earlier query overwrites the latest search results.

## Record your own local app

Enter a loopback target and comma-separated API paths. Use an exact path such as `/api/search` or a prefix such as `/api/runs/*`. A separate Chromium window captures clicks and text fills. Prefer unique `data-testid` attributes for recorded controls. Set a unique test ID or role and accessible name for the final assertion. Wait for requests to complete before finishing the recording.

Your app must emit an event after it has applied or discarded each captured response. Use the event name in the recorder and include the path with its query string in the event detail.

```js
document.dispatchEvent(new CustomEvent('race:handled', {
  detail: { path: '/api/search?q=new' },
}));
```

Use synthetic or approved response data. Captures include selected JSON bodies, full request paths and supported text inputs. Password field values and request headers are excluded. The recorder handles one page, same-origin JSON GET fixtures, and a final visible text assertion. Replays block cross-origin traffic and non-GET requests. Requests to the same path are numbered and preserve their relative release order. Browser navigation, service workers, and actions other than clicks and fills are outside the supported recording flow.

## How it works

**Why test only some orders?** The number of possible orders grows factorially. Exploration uses a fixed budget and swaps neighboring responses only if both requests were already issued at the earlier response slot. Replay also waits for the real request to reach the gate, so an infeasible order receives an inconclusive result.

**When is a response fully handled?** The network gate and the application event are separate. The recorder releases a response, waits for the application event, and only then advances. A passing screenshot taken while a stale response is pending would miss this bug.

**What makes a reduction valid?** A shorter action sequence must pass the original order and produce the same stale text at the same assertion in the failing order. Missing requests and timeouts fail the reduction trial. The exporter preserves the confirmed release order.

## Verification

```sh
npm run typecheck
npm test
```

| Dashboard variant | Release order | Final text | Outcome |
| --- | --- | --- | --- |
| Buggy | A → B | Run B | Pass |
| Buggy | B → A | Run A | Assertion fails |
| Fixed | A → B | Run B | Pass |
| Fixed | B → A | Run B | Pass |

The reduced dashboard trace went from **3 actions to 2 in 5 trials**. The standalone export failed **10/10** runs on the buggy variant at the expected assertion and passed **10/10** on the fixed variant with retries disabled. The checks ran with Node.js 26.0.0, TypeScript 6.0.3 and Playwright 1.60.0. The macOS workspace was tested with `RACE_SINGLE_PROCESS=1` because its sandbox prevented Chromium's normal multiprocess launch. A GitHub Actions verification workflow is included.

## Interview story

“I found a timing bug while checking my webhook delivery dashboard. Switching runs worked during normal use, but an older request could finish after the switch and replace the new run's data. I built a recorder that takes a passing interaction, changes the response order, and generates a regression test. Then I verified the same test failed before the fix and passed after it.”
