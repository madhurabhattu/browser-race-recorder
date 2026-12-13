const get = id => document.getElementById(id);
const replay = get('replay');

replay.addEventListener('click', async () => {
  const order = document.querySelector('input[name="order"]:checked').value;
  const timeline = get('timeline');
  timeline.replaceChildren();
  replay.disabled = true;
  get('status').textContent = 'Run B is selected. Both responses are pending.';
  for (const id of ['buggy', 'fixed']) {
    get(id).value = 'Run A';
    get(id + '-result').textContent = '';
  }
  for (const run of order) {
    await new Promise(resolve => setTimeout(resolve, 350));
    get('buggy').value = 'Run ' + run;
    if (run === 'B') get('fixed').value = 'Run B';
    const item = document.createElement('li');
    item.textContent = 'Run ' + run + ' arrived. ' + (run === 'A' ? 'The fixed dashboard discarded the stale refresh.' : 'Both dashboards displayed Run B.');
    timeline.append(item);
  }
  const stale = order === 'BA';
  get('buggy-result').textContent = stale ? 'Failed. A stale response overwrote B.' : 'Passed. Final selection is B.';
  get('fixed-result').textContent = 'Passed. Final selection is B.';
  get('status').textContent = stale ? 'The reversed order reproduced the bug.' : 'Both versions passed with this response order.';
  replay.disabled = false;
});
