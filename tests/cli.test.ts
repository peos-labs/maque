import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const entry = fileURLToPath(
  new URL('../apps/cli/dist/index.js', import.meta.url),
);
const manifest = JSON.parse(
  readFileSync(new URL('../apps/cli/package.json', import.meta.url), 'utf8'),
) as { version: string };

test('CLI help exits successfully and uses stdout', () => {
  for (const args of [[], ['--help'], ['-h']]) {
    const result = spawnSync(process.execPath, [entry, ...args], {
      encoding: 'utf8',
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /Usage: maque/);
    assert.equal(result.stderr, '');
  }
});

test('CLI reports the package software version', () => {
  for (const option of ['--version', '-v']) {
    const result = spawnSync(process.execPath, [entry, option], {
      encoding: 'utf8',
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0);
    assert.equal(result.stdout, `${manifest.version}\n`);
    assert.equal(result.stderr, '');
  }
});

test('unsupported input fails and uses stderr', () => {
  for (const args of [['init'], ['--unknown'], ['--version', 'extra']]) {
    const result = spawnSync(process.execPath, [entry, ...args], {
      encoding: 'utf8',
    });
    assert.ifError(result.error);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /maque --help/);
  }
});
