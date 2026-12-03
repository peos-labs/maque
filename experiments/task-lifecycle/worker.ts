import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { claimIn, Store } from './model.ts';

const [directory, mode, actor] = process.argv.slice(2);
assert.ok(directory && mode && actor && process.send);
const store = new Store(directory);

if (mode === 'crash') {
  const token = await store.update((state) => claimIn(state, actor, 1_000));
  assert.ok(token);
  await writeFile(
    join(directory, 'artifact.json'),
    `${JSON.stringify({ task: 'query', execution: token, contract: 'basic-query', items: [] })}\n`,
  );
  process.send({ type: 'artifact', token });
  // The coordinator SIGKILLs this actual process after the artifact is visible,
  // before it can report a task outcome. The IPC listener keeps it alive.
  await once(process, 'message');
  throw new Error('Crash worker must never be allowed to report success');
}

// Both independent processes read the same initial state before the parent
// releases the barrier. This makes the stale-read counterexample reproducible.
const snapshot = await store.read();
process.send({ type: 'ready' });
await once(process, 'message');
let token: string | null;
if (mode === 'naive') {
  token = claimIn(snapshot, actor, 1_000);
  await store.replace(snapshot);
} else {
  assert.equal(mode, 'guarded');
  token = await store.update((state) => claimIn(state, actor, 1_000));
}
process.send({ type: 'done', actor, token });
process.disconnect?.();
