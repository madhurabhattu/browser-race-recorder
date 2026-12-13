const $ = id => document.getElementById(id);
let scenario;
let recording = false;
let confirmed = false;
let busy = false;

$('target').value = location.origin + '/demo';
$('routes').value = '/api/runs/*';

function controls() {
  for (const id of ['start', 'example', 'search-example']) $(id).disabled = busy || recording;
  for (const id of ['finish', 'preview', 'stop']) $(id).disabled = busy || !recording;
  $('explore').disabled = busy || recording || !scenario;
  $('minimize').disabled = busy || !confirmed;
  $('export').disabled = busy || !confirmed;
}

function status(heading, message) {
  $('connection').textContent = heading;
  $('message').textContent = message;
}

async function api(path, body = {}) {
  const response = await fetch('/control/' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || response.statusText);
  return data;
}

function bind(id, pending, run) {
  $(id).onclick = async () => {
    busy = true;
    controls();
    status(pending, 'Working…');
    try {
      await run();
    } catch (error) {
      status('Operation stopped', error.message);
    } finally {
      busy = false;
      controls();
    }
  };
}

function timeline(id, events) {
  const el = $(id);
  el.replaceChildren();
  el.classList.toggle('empty', !events?.length);
  if (!events?.length) el.textContent = 'No events';
  for (const item of events ?? []) {
    const node = document.createElement('span');
    node.className = 'event' + (id === 'failure' && item.phase === 'released' ? ' fail' : '');
    const request = scenario.requests.find(value => value.id === item.id);
    node.append(document.createElement('i'), (request?.path ?? item.id) + ' · ' + item.phase);
    el.append(node);
  }
}

function showScenario(value) {
  scenario = value;
  confirmed = false;
  timeline('baseline');
  timeline('failure');
  $('request-count').textContent = value.requests.length;
  $('trial-count').textContent = 0;
  $('outcome').textContent = 'RECORDED';
  $('outcome-short').textContent = 'Ready';
  $('request-log').textContent = value.requests.map(item =>
    [item.path, '#' + item.occurrence, item.status, item.issued + ' → ' + item.received].join('  ')).join('\n');
  status('Recording saved', value.actions.length + ' actions captured. Expected text: ' + value.assertion.text);
}

bind('start', 'Opening browser', async () => {
  const routes = $('routes').value.split(',').map(value => value.trim()).filter(Boolean);
  await api('start', { target: $('target').value.trim(), routes });
  recording = true;
  scenario = undefined;
  confirmed = false;
  status('Recording interactions', 'Perform the interaction in the recording browser, then return here to finish.');
});

bind('stop', 'Closing browser', async () => {
  await api('stop');
  recording = false;
  status('Recording stopped', 'Start a new recording when ready.');
});

$('locator-kind').onchange = () => {
  const role = $('locator-kind').value === 'role';
  $('locator-label').innerHTML = role
    ? '<label>Role<input id="locator" value="button"></label><label>Accessible name<input id="locator-name"></label>'
    : '<label>Test ID<input id="locator" value="detail"></label>';
};

function assertionLocator() {
  const input = $('locator').value.trim();
  return $('locator-kind').value === 'testId'
    ? { testId: input } : { role: input, name: $('locator-name').value.trim() };
}

bind('preview', 'Checking locator', async () => {
  const { text } = await api('preview', { locator: assertionLocator() });
  status('Locator matched', 'Current text: ' + JSON.stringify(text));
});

bind('finish', 'Saving recording', async () => {
  const assertion = { locator: assertionLocator(), text: $('expected').value.trim() };
  const result = await api('finish', { assertion, event: $('event').value.trim() });
  recording = false;
  showScenario(result.scenario);
});

for (const [id, fixture] of [['example', 'dashboard'], ['search-example', 'search']]) {
  bind(id, 'Recording example', async () => {
    const result = await api('example', { fixture });
    showScenario(result.scenario);
  });
}

bind('explore', 'Exploring response orders', async () => {
  const { exploration } = await api('explore', { budget: Number($('budget').value) });
  const { baseline, failure, confirmation, tried } = exploration;
  confirmed = confirmation?.outcome === 'assertion-failed' && confirmation.observed === failure?.observed;
  timeline('baseline', baseline.timeline);
  timeline('failure', failure?.timeline);
  $('trial-count').textContent = tried.length;
  const inconclusive = tried.filter(result => result.outcome === 'inconclusive').length;
  const label = baseline.outcome !== 'pass' ? 'Baseline failed' :
    confirmed ? 'Failure confirmed' : failure ? 'Failure unconfirmed' : 'No failure in schedules tried';
  $('outcome').textContent = label;
  $('outcome-short').textContent = confirmed ? 'Failed' : baseline.outcome !== 'pass' ? 'Baseline' : failure ? 'Unconfirmed' : 'No failure';
  status(label, baseline.diagnostic ?? (failure
    ? 'Expected ' + JSON.stringify(scenario.assertion.text) + '. Observed ' + JSON.stringify(failure.observed) + '.'
    : tried.length + ' alternate schedules tried. ' + inconclusive + ' inconclusive.'));
});

bind('minimize', 'Reducing the failing sequence', async () => {
  const { reduction } = await api('minimize');
  status('Reduction complete', reduction.originalActions + ' → ' + reduction.finalActions +
    ' actions across ' + reduction.trials + ' trials.');
});

bind('export', 'Preparing Playwright test', async () => {
  const { source } = await api('export');
  const url = URL.createObjectURL(new Blob([source], { type: 'text/typescript' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'race-regression.spec.ts';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  status('Test exported', 'Run the downloaded spec with Playwright Test as described in the README.');
});

controls();
