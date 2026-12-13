import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, symlink, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { test } from 'node:test';
import { promisify, stripVTControlCharacters } from 'node:util';
import { recorderServer } from '../src/server.ts';

test('standalone example runs from a clean directory and fails only at the stale-text assertion', { timeout: 30_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'race-recorder-spec-'));
  const packagePath = resolve('node_modules');
  const server = recorderServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address === 'object');
  try {
    await symlink(packagePath, join(directory, 'node_modules'), 'junction');
    await copyFile('examples/dashboard-race.spec.ts', join(directory, 'dashboard-race.spec.ts'));
    for (const fixed of [true, false]) {
      const target: string = 'http://127.0.0.1:' + address.port + '/demo' + (fixed ? '?fixed' : '');
      const result: { stdout: string; code: number } = await promisify(execFile)(process.execPath, [
        join(packagePath, '@playwright/test/cli.js'), 'test', '--workers=1', '--retries=0', '--reporter=json',
      ], { cwd: directory, env: { ...process.env, TARGET_URL: target } })
        .then(({ stdout }) => ({ stdout, code: 0 }))
        .catch(error => ({ stdout: String(error.stdout), code: error.code }));
      assert.equal(result.code, fixed ? 0 : 1, result.stdout);
      const report = JSON.parse(result.stdout);
      assert.equal(report.stats.expected, fixed ? 1 : 0);
      assert.equal(report.stats.unexpected, fixed ? 0 : 1);
      if (!fixed) {
        const failure = report.suites[0].specs[0].tests[0].results[0].error;
        assert.match(stripVTControlCharacters(failure.snippet), /expect\(\(await assertion\.innerText\(\)\)\.trim\(\)\)\.toBe/);
        const message = stripVTControlCharacters(failure.message);
        assert.match(message, /Expected:\s+"Run B"/);
        assert.match(message, /Received:\s+"Run A"/);
      }
    }
  } finally {
    server.close();
    await rm(directory, { recursive: true, force: true });
  }
});
