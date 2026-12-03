import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { cpus, platform, release, tmpdir } from 'node:os';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  acceptRecoveredArtifact,
  applyChange,
  assertActiveClaim,
  basisOf,
  claimIn,
  dependenciesMet,
  expireExecution,
  fixture,
  observeMultipleWriters,
  processDelivery,
  propose,
  review,
  Store,
  taskOf,
} from './model.ts';
import type { State } from './model.ts';

interface Message {
  type: string;
  token?: string | null;
}

const args = process.argv.slice(2);
assert.ok(args.length === 0 || (args.length === 2 && args[0] === '--output'));
const output = resolve(args[1] ?? '.artifacts/task-lifecycle');
const directory = fileURLToPath(new URL('./', import.meta.url));
const work = await mkdtemp(join(tmpdir(), 'maque task experiment '));
const children = new Set<ChildProcess>();
const checks: { name: string; status: 'passed'; evidence: unknown }[] = [];
const rounds = 12;
await mkdir(output, { recursive: true });

function passed(name: string, evidence: unknown): void {
  checks.push({ name, status: 'passed', evidence });
  console.log(`PASS ${name}`);
}

async function save(name: string, value: unknown): Promise<void> {
  await writeFile(join(output, name), `${JSON.stringify(value, null, 2)}\n`);
}

async function newStore(name: string, state = fixture()): Promise<Store> {
  const path = join(work, name);
  await mkdir(path);
  const store = new Store(path);
  await store.replace(state);
  return store;
}

function start(store: Store, mode: string, actor: string): ChildProcess {
  const child = fork(
    join(directory, 'worker.ts'),
    [store.directory, mode, actor],
    {
      silent: true,
      execArgv: [],
    },
  );
  children.add(child);
  child.once('close', () => children.delete(child));
  return child;
}

function message(child: ChildProcess, type: string): Promise<Message> {
  return new Promise((fulfill, reject) => {
    let stderr = '';
    const capture = (chunk: Buffer): void => {
      stderr += chunk.toString();
    };
    child.stderr?.on('data', capture);
    const cleanup = (): void => {
      clearTimeout(timer);
      child.off('message', receive);
      child.off('error', failed);
      child.off('exit', exited);
      child.stderr?.off('data', capture);
    };
    const receive = (value: Message): void => {
      if (value.type === type) {
        cleanup();
        fulfill(value);
      }
    };
    const failed = (error: Error): void => {
      cleanup();
      reject(error);
    };
    const exited = (
      code: number | null,
      signal: NodeJS.Signals | null,
    ): void => {
      failed(
        new Error(`Worker exited before ${type}: ${code}/${signal} ${stderr}`),
      );
    };
    const timer = setTimeout(
      () => failed(new Error(`Worker timed out: ${type} ${stderr}`)),
      10_000,
    );
    child.on('message', receive);
    child.once('error', failed);
    child.once('exit', exited);
  });
}

async function claims(): Promise<void> {
  const outcomes: Record<string, number[]> = { naive: [], guarded: [] };
  for (const mode of ['naive', 'guarded'] as const) {
    for (let index = 0; index < rounds; index += 1) {
      const store = await newStore(`${mode}-${index}`);
      const workers = ['agent-a', 'agent-b'].map((actor) =>
        start(store, mode, actor),
      );
      const exits = workers.map((child) => once(child, 'exit'));
      await Promise.all(workers.map((child) => message(child, 'ready')));
      const done = workers.map((child) => message(child, 'done'));
      for (const child of workers) child.send({ type: 'go' });
      const replies = await Promise.all(done);
      const exitResults = await Promise.all(exits);
      for (const [code, signal] of exitResults) {
        assert.equal(code, 0);
        assert.equal(signal, null);
      }
      const count = replies.filter((reply) => reply.token !== null).length;
      outcomes[mode]!.push(count);
      assert.equal(count, mode === 'naive' ? 2 : 1);
      const final = await store.read();
      assert.equal(final.executions.length, 1);
      assert.ok(taskOf(final, 'query').claim);
    }
  }
  passed('S1a 未加保护的领取可重复成功（真实双进程对照）', {
    rounds,
    claimants: outcomes.naive,
  });
  passed('S1b 原子领取使每轮只有一个成功者', {
    rounds,
    claimants: outcomes.guarded,
  });
  await save('01-claim-races.json', {
    participants: 2,
    roundsPerMode: rounds,
    outcomes,
  });
}

async function interruption(): Promise<void> {
  const store = await newStore('interruption');
  const worker = start(store, 'crash', 'agent-a');
  const exit = once(worker, 'exit');
  const produced = await message(worker, 'artifact');
  assert.ok(produced.token);
  assert.ok(worker.kill('SIGKILL'));
  const [code, signal] = await exit;
  assert.equal(code, null);
  assert.equal(signal, 'SIGKILL');
  const restarted = new Store(store.directory);
  const before = await restarted.read();
  assert.equal(taskOf(before, 'query').status, 'running');
  assert.equal(before.acceptances.length, 0);
  await expireExecution(restarted, 1_200); // Injected logical lease time, not a wall-clock sleep.
  const interrupted = await restarted.read();
  assert.equal(interrupted.executions[0]?.status, 'unknown');
  assert.equal(taskOf(interrupted, 'query').status, 'blocked');
  assert.equal(
    dependenciesMet(interrupted, taskOf(interrupted, 'consumer')),
    false,
  );
  await assert.rejects(
    restarted.update((state) =>
      assertActiveClaim(state, 'agent-a', produced.token!, 1_201),
    ),
    /No active claim/,
  );
  passed('S2a SIGKILL 后保留未知结果并撤销旧执行权', {
    signal,
    taskStatus: 'blocked',
    executionStatus: 'unknown',
  });

  const artifact = await readFile(join(store.directory, 'artifact.json'));
  await writeFile(join(store.directory, 'artifact.json'), '{"task":"wrong"}');
  await assert.rejects(
    acceptRecoveredArtifact(restarted, produced.token, basisOf(interrupted)),
  );
  assert.equal((await restarted.read()).acceptances.length, 0);
  await writeFile(join(store.directory, 'artifact.json'), artifact);
  passed('S2b 存在文件不足以验收，内容不符时拒绝', {
    acceptancesAfterInvalidArtifact: 0,
  });

  const changed = await newStore('artifact-stale-basis', interrupted);
  await writeFile(join(changed.directory, 'artifact.json'), artifact);
  await observeMultipleWriters(changed);
  await assert.rejects(
    acceptRecoveredArtifact(
      changed,
      produced.token,
      basisOf(await changed.read()),
    ),
    /condition basis is stale/,
  );
  passed('S2c 成果产生时的客观条件已变化，拒绝直接沿用', {
    acceptances: (await changed.read()).acceptances.length,
  });

  const changedDefinition = await newStore(
    'artifact-changed-definition',
    interrupted,
  );
  await writeFile(join(changedDefinition.directory, 'artifact.json'), artifact);
  await changedDefinition.update((state) => {
    const query = taskOf(state, 'query');
    state.tasks.prerequisite = {
      ...structuredClone(query),
      id: 'prerequisite',
      version: 1,
      title: '新发现的必要前置工作',
      deliverable: 'required-evidence',
      status: 'ready',
      dependencies: [],
      claim: null,
    };
    query.dependencies.push('prerequisite');
    query.version += 1;
  });
  await assert.rejects(
    acceptRecoveredArtifact(
      changedDefinition,
      produced.token,
      basisOf(await changedDefinition.read()),
    ),
    /task definition is stale/,
  );
  const afterDefinitionRejection = await changedDefinition.read();
  assert.equal(afterDefinitionRejection.acceptances.length, 0);
  assert.equal(taskOf(afterDefinitionRejection, 'query').status, 'blocked');
  assert.equal(
    afterDefinitionRejection.events.some(
      (event) => event.type === 'task.completed',
    ),
    false,
  );
  passed('S2e 恢复期间新增前置工作使原任务定义过期，拒绝旧成果', {
    taskStatus: 'blocked',
    acceptances: 0,
  });

  const dependencyState = fixture();
  dependencyState.tasks.prerequisite = {
    ...structuredClone(taskOf(dependencyState, 'query')),
    id: 'prerequisite',
    title: '原已满足的必要前置工作',
    status: 'completed',
  };
  taskOf(dependencyState, 'query').dependencies.push('prerequisite');
  const reopened = await newStore(
    'artifact-reopened-prerequisite',
    dependencyState,
  );
  const reopenedToken = await reopened.update((state) =>
    claimIn(state, 'agent-a', 1_000),
  );
  assert.ok(reopenedToken);
  await writeFile(
    join(reopened.directory, 'artifact.json'),
    JSON.stringify({
      task: 'query',
      execution: reopenedToken,
      contract: 'basic-query',
      items: [],
    }),
  );
  await expireExecution(reopened, 1_200);
  await reopened.update((state) => {
    const prerequisite = taskOf(state, 'prerequisite');
    prerequisite.status = 'ready';
    prerequisite.version += 1;
  });
  await assert.rejects(
    acceptRecoveredArtifact(
      reopened,
      reopenedToken,
      basisOf(await reopened.read()),
    ),
    /Current dependencies are not satisfied/,
  );
  assert.equal((await reopened.read()).acceptances.length, 0);
  passed('S2f 任务定义未变但原前置工作重新打开，恢复验收仍需拒绝', {
    definitionUnchanged: true,
    acceptances: 0,
  });

  await acceptRecoveredArtifact(
    restarted,
    produced.token,
    basisOf(interrupted),
  );
  const accepted = await restarted.read();
  assert.equal(accepted.executions.length, 1);
  assert.equal(accepted.executions[0]?.status, 'unknown');
  assert.equal(taskOf(accepted, 'query').status, 'completed');
  assert.equal(accepted.acceptances.length, 1);
  assert.equal(dependenciesMet(accepted, taskOf(accepted, 'consumer')), true);
  passed('S2d 接手核实后复用已有成果，无须重复执行', {
    executions: 1,
    acceptances: 1,
    originalExecution: 'unknown',
  });
  await save('02-interruption-recovery.json', {
    signal,
    before,
    interrupted,
    accepted,
    artifact: JSON.parse(artifact.toString()) as unknown,
    changedDefinitionRejected: afterDefinitionRejection,
    reopenedPrerequisiteRejected: await reopened.read(),
  });
}

async function reviewChanges(): Promise<State> {
  const unsafe = await newStore('task-only-review');
  await propose(unsafe, 'C1');
  await review(unsafe, 'C1');
  await observeMultipleWriters(unsafe);
  assert.equal(await applyChange(unsafe, 'C1', 'task-only'), 'applied');
  const unsafeState = await unsafe.read();
  assert.equal(unsafeState.condition.writers, 2);
  assert.equal(
    taskOf(unsafeState, 'query').dependencies.includes('concurrency'),
    false,
  );
  passed('S3a 只检查被修改任务版本，会错误接受过期审核（对照）', {
    writers: 2,
    missingConcurrencyPrerequisite: true,
  });

  const guarded = await newStore('all-basis-review');
  await propose(guarded, 'C1');
  await review(guarded, 'C1');
  await observeMultipleWriters(guarded);
  assert.equal(await applyChange(guarded, 'C1', 'all-basis'), 'stale');
  const stale = await guarded.read();
  assert.equal(taskOf(stale, 'query').version, 1);
  assert.equal(stale.tasks.statistics, undefined);
  assert.equal(
    stale.events.some((event) => event.type === 'change.applied'),
    false,
  );
  passed('S3b 审核读集变化使批准失效，整组修改均未生效', {
    queryVersion: 1,
    newTasks: 0,
  });

  const revisedProposal = await newStore('approved-proposal-revised');
  await propose(revisedProposal, 'C1');
  await review(revisedProposal, 'C1');
  await revisedProposal.update((state) => {
    const change = state.changes.C1;
    assert.ok(change);
    // Fault injection: a proposal is edited after its approval, while every
    // recorded task/need/condition version stays unchanged.
    change.edited.deliverable = 'different-unreviewed-delivery';
  });
  assert.equal(await applyChange(revisedProposal, 'C1', 'all-basis'), 'stale');
  const revisedRejected = await revisedProposal.read();
  assert.equal(taskOf(revisedRejected, 'query').deliverable, 'basic-query');
  assert.equal(revisedRejected.tasks.statistics, undefined);
  assert.equal(
    revisedRejected.events.some((event) => event.type === 'change.applied'),
    false,
  );
  passed('S3d 审核绑定提案内容，批准后修改提案不能沿用旧批准', {
    changeStatus: revisedRejected.changes.C1?.status,
    taskDeliverable: 'basic-query',
  });

  await propose(guarded, 'C2');
  await review(guarded, 'C2');
  assert.equal(await applyChange(guarded, 'C2', 'all-basis'), 'applied');
  const fresh = await guarded.read();
  assert.equal(fresh.changes.C1?.status, 'stale');
  assert.equal(fresh.changes.C2?.status, 'applied');
  assert.equal(taskOf(fresh, 'query').deliverable, 'basic-query');
  assert.deepEqual(taskOf(fresh, 'consumer').dependencies, ['query']);
  assert.deepEqual(taskOf(fresh, 'query').dependencies, ['concurrency']);
  assert.equal(fresh.tasks.statistics?.parent, 'root');
  assert.equal(fresh.tasks.concurrency?.parent, 'root');
  assert.equal(dependenciesMet(fresh, taskOf(fresh, 'query')), false);
  assert.equal(dependenciesMet(fresh, taskOf(fresh, 'consumer')), false);
  passed('S3c 重新设计并审核后完成拆分，保留下游交付并补充前置任务', {
    tasks: Object.keys(fresh.tasks),
    blocked: ['query', 'consumer'],
  });
  await save('03-review-basis.json', {
    unsafeState,
    stale,
    revisedRejected,
    fresh,
  });
  return fresh;
}

async function notifications(state: State): Promise<void> {
  // A new Store simulates a restarted coordinator. agent-b stayed offline
  // throughout proposal/review/application and has not acknowledged any event.
  const store = await newStore('notifications', state);
  const event = state.events.find((item) => item.type === 'change.applied');
  assert.ok(event);
  assert.equal(
    state.deliveries.filter(
      (item) => item.actor === 'agent-b' && item.status === 'pending',
    ).length,
    state.events.length,
  );
  assert.equal(
    await processDelivery(store, event.id, 'agent-b', true),
    'failed',
  );
  const failed = await store.read();
  assert.equal(
    failed.deliveries.find(
      (item) => item.event === event.id && item.actor === 'agent-b',
    )?.status,
    'pending',
  );
  assert.equal(await processDelivery(store, event.id, 'agent-b'), 'processed');
  assert.equal(await processDelivery(store, event.id, 'agent-b'), 'duplicate');
  assert.equal(await processDelivery(store, event.id, 'reviewer'), 'processed');
  const final = await store.read();
  assert.equal(
    final.handling.filter((item) => item.actor === 'agent-b').length,
    2,
  );
  const successful = final.handling.find(
    (item) => item.actor === 'agent-b' && item.status === 'succeeded',
  );
  assert.match(successful?.result ?? '', /query:blocked/);
  passed('S4a 离线参与者恢复后能补读，失败处理可重试', {
    pendingEventsOnReturn: state.events.length,
    attempts: ['failed', 'succeeded'],
  });
  passed('S4b 同一参与者重复处理不重复生效，其他参与者独立确认', {
    agentBAttempts: 2,
    reviewerAttempts: 1,
    businessResult: 'query:blocked',
    handlingStatus: 'succeeded',
  });
  await save('04-notification-replay.json', final);
}

try {
  const startedAt = new Date().toISOString();
  await claims();
  await interruption();
  await notifications(await reviewChanges());
  const sourceHashes: Record<string, string> = {};
  for (const name of ['model.ts', 'worker.ts', 'run.ts']) {
    sourceHashes[name] = createHash('sha256')
      .update(await readFile(join(directory, name)))
      .digest('hex');
  }
  await save('summary.json', {
    experiment: 'Maque task lifecycle — isolated executable model',
    startedAt,
    finishedAt: new Date().toISOString(),
    environment: {
      node: process.version,
      platform: platform(),
      kernel: release(),
      arch: process.arch,
      logicalCpus: cpus().length,
    },
    sourceHashes,
    checks,
    limitations: [
      'Actors and reviewer are scripted processes/rules, not actual language-model agents.',
      'Lease expiration uses injected logical time; SIGKILL and independent claim processes are real.',
      'Crash occurs after a persisted checkpoint, outside the storage lock.',
      'One local JSON snapshot, trusted temporary directory; no network, OS portability, power-loss durability or production filesystem guarantees tested.',
      'Review validates only declared fixture rules and recorded read-set versions; it does not establish semantic completeness or prevent goal drift.',
      'Event effects and deduplication are local to the JSON transaction; external side effects and exactly-once execution are not tested.',
    ],
  });
  console.log(`Completed ${checks.length} checks. Results: ${output}`);
} finally {
  const pending = [...children].map(async (child) => {
    const closed = once(child, 'close');
    child.kill('SIGKILL');
    await closed;
  });
  await Promise.allSettled(pending);
  await rm(work, { recursive: true, force: true });
}
