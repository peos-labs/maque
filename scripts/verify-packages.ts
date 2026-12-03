import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const pnpmEntry = process.env.npm_execpath;
assert.ok(pnpmEntry, 'Run this check through pnpm verify:packages.');

function runPnpm(args: string[], cwd: string): string {
  const result = spawnSync(process.execPath, [pnpmEntry!, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 120_000,
  });
  assert.ifError(result.error);
  assert.equal(
    result.status,
    0,
    `${args.join(' ')}\n${result.stdout}\n${result.stderr}`,
  );
  return result.stdout.trim();
}

const workspace = JSON.parse(
  readFileSync(join(root, 'package.json'), 'utf8'),
) as {
  packageManager: string;
};
const sdk = JSON.parse(
  readFileSync(join(root, 'packages/sdk/package.json'), 'utf8'),
) as { version: string };
const cli = JSON.parse(
  readFileSync(join(root, 'apps/cli/package.json'), 'utf8'),
) as { version: string };
const consumer = mkdtempSync(join(tmpdir(), 'maque package check '));

try {
  for (const name of ['@peos-labs/maque-sdk', '@peos-labs/maque']) {
    runPnpm(['--filter', name, 'pack', '--pack-destination', consumer], root);
  }

  const archives = readdirSync(consumer).filter((name) =>
    name.endsWith('.tgz'),
  );
  assert.equal(archives.length, 2);
  writeFileSync(
    join(consumer, 'package.json'),
    JSON.stringify({
      name: 'maque-package-consumer',
      version: '0.0.0',
      private: true,
      type: 'module',
      packageManager: workspace.packageManager,
    }),
  );

  // pnpm exec handles npm's Windows shim without shell command construction.
  // Both tarballs are installed together; npm must resolve the SDK locally.
  runPnpm(
    [
      'exec',
      'npm',
      'install',
      '--offline',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--package-lock=false',
      ...archives.map((name) => join(consumer, name)),
    ],
    consumer,
  );

  for (const name of ['maque-sdk', 'maque']) {
    const directory = join(consumer, 'node_modules/@peos-labs', name);
    const entries = readdirSync(directory);
    assert.ok(entries.includes('dist'));
    assert.ok(
      entries.every((entry) =>
        ['dist', 'README.md', 'package.json'].includes(entry),
      ),
    );
    const manifest = readFileSync(join(directory, 'package.json'), 'utf8');
    assert.ok(!manifest.includes('workspace:'));
  }

  const installedCli = JSON.parse(
    readFileSync(
      join(consumer, 'node_modules/@peos-labs/maque/package.json'),
      'utf8',
    ),
  ) as { dependencies: Record<string, string> };
  assert.equal(installedCli.dependencies['@peos-labs/maque-sdk'], sdk.version);
  assert.equal(runPnpm(['exec', 'maque', '--version'], consumer), cli.version);
  assert.match(runPnpm(['exec', 'maque', '--help'], consumer), /Usage: maque/);
  runPnpm(
    [
      'exec',
      'node',
      '--input-type=module',
      '-e',
      "await import('@peos-labs/maque-sdk')",
    ],
    consumer,
  );

  writeFileSync(
    join(consumer, 'consumer.ts'),
    "import * as sdk from '@peos-labs/maque-sdk';\nvoid sdk;\n",
  );
  runPnpm(
    [
      'exec',
      'node',
      join(root, 'node_modules/typescript-native/bin/tsc'),
      '--noEmit',
      '--strict',
      '--module',
      'NodeNext',
      '--target',
      'ES2023',
      'consumer.ts',
    ],
    consumer,
  );
  console.log(
    'Package checks passed: offline install, CLI bin, SDK import and declarations.',
  );
} finally {
  rmSync(consumer, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
}
