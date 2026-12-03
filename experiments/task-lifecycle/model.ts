// Experimental model only. No SDK exports or production storage contract.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { open, readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export interface Task {
  id: string;
  version: number;
  parent: string | null;
  need: string;
  title: string;
  deliverable: string;
  dependencies: string[];
  priority: number;
  status: 'ready' | 'running' | 'blocked' | 'completed';
  claim: { actor: string; token: string; until: number } | null;
}

interface Execution {
  id: string;
  task: string;
  actor: string;
  status: 'running' | 'unknown';
  input: {
    needVersion: number;
    conditionVersion: number;
    deliverable: string;
    taskDefinitionHash: string;
  };
}

interface Change {
  id: string;
  status: 'proposed' | 'approved' | 'stale' | 'applied';
  reason: string;
  basis: Record<string, number>;
  edited: Task;
  added: Task[];
  review: { actor: string; checks: string[]; contentHash: string } | null;
}

interface Event {
  id: string;
  type: string;
  affected: string[];
  detail: string;
}

interface Delivery {
  event: string;
  actor: string;
  status: 'pending' | 'processed';
}

export interface State {
  tasks: Record<string, Task>;
  need: { id: string; version: number; text: string };
  condition: { id: string; version: number; writers: number };
  executions: Execution[];
  changes: Record<string, Change>;
  events: Event[];
  participants: string[];
  deliveries: Delivery[];
  handling: {
    event: string;
    actor: string;
    status: 'succeeded' | 'failed';
    result: string;
  }[];
  acceptances: {
    task: string;
    execution: string;
    artifactHash: string;
    basis: Record<string, number>;
    conclusion: string;
  }[];
}

export function fixture(): State {
  const task = (id: string, title: string, dependencies: string[]): Task => ({
    id,
    version: 1,
    parent: id === 'root' ? null : 'root',
    need: 'R1',
    title,
    deliverable: id === 'query' ? 'basic-query' : title,
    dependencies,
    priority: id === 'query' ? 10 : 1,
    status: dependencies.length > 0 || id === 'root' ? 'blocked' : 'ready',
    claim: null,
  });
  return {
    tasks: {
      root: task('root', '恢复工程上下文', []),
      query: task('query', '基础查询及扩展能力', []),
      consumer: task('consumer', '使用基础查询结果', ['query']),
    },
    need: { id: 'R1', version: 1, text: '能够获取当前工程状态' },
    condition: { id: 'storage', version: 1, writers: 1 },
    executions: [],
    changes: {},
    events: [],
    participants: ['agent-a', 'agent-b', 'reviewer'],
    deliveries: [],
    handling: [],
    acceptances: [],
  };
}

function emit(
  state: State,
  type: string,
  affected: string[],
  detail: string,
): string {
  const id = `E${state.events.length + 1}`;
  state.events.push({ id, type, affected, detail });
  for (const actor of state.participants) {
    state.deliveries.push({ event: id, actor, status: 'pending' });
  }
  return id;
}

export function taskOf(state: State, id: string): Task {
  const task = state.tasks[id];
  assert.ok(task, `Missing task: ${id}`);
  return task;
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

// Lifecycle changes (claim, status and version) do not change the work definition.
// Definition changes conservatively require re-evaluation of existing artifacts.
function taskDefinitionHash(task: Task): string {
  return digest({
    id: task.id,
    parent: task.parent,
    need: task.need,
    title: task.title,
    deliverable: task.deliverable,
    dependencies: task.dependencies,
  });
}

function changeContentHash(change: Change): string {
  return digest({
    id: change.id,
    reason: change.reason,
    basis: change.basis,
    edited: change.edited,
    added: change.added,
  });
}

// One JSON snapshot makes each experimental transition (including its events)
// atomic. The lock is intentionally fail-closed: stale lock recovery is NOT tested.
export class Store {
  readonly directory: string;

  constructor(directory: string) {
    this.directory = directory;
  }

  async read(): Promise<State> {
    return JSON.parse(
      await readFile(join(this.directory, 'state.json'), 'utf8'),
    ) as State;
  }

  async replace(state: State): Promise<void> {
    const temporary = join(this.directory, `.tmp-${randomUUID()}`);
    const handle = await open(temporary, 'wx');
    try {
      await handle.writeFile(`${JSON.stringify(state, null, 2)}\n`);
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await rename(temporary, join(this.directory, 'state.json'));
    } finally {
      await unlink(temporary).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      });
    }
  }

  async update<T>(action: (state: State) => T): Promise<T> {
    const path = join(this.directory, '.lock');
    const deadline = Date.now() + 5_000;
    let lock;
    for (;;) {
      try {
        lock = await open(path, 'wx');
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        assert.ok(Date.now() < deadline, 'Experimental store lock timed out');
        await delay(5);
      }
    }
    try {
      const state = await this.read();
      const result = action(state);
      await this.replace(state);
      return result;
    } finally {
      await lock.close();
      await unlink(path);
    }
  }
}

export function dependenciesMet(state: State, task: Task): boolean {
  return task.dependencies.every(
    (id) => state.tasks[id]?.status === 'completed',
  );
}

export function claimIn(
  state: State,
  actor: string,
  now: number,
): string | null {
  const task = taskOf(state, 'query');
  if (
    task.status !== 'ready' ||
    task.claim !== null ||
    !dependenciesMet(state, task)
  )
    return null;
  const token = randomUUID();
  task.status = 'running';
  task.version += 1;
  task.claim = { actor, token, until: now + 100 };
  state.executions.push({
    id: token,
    task: task.id,
    actor,
    status: 'running',
    input: {
      needVersion: state.need.version,
      conditionVersion: state.condition.version,
      deliverable: task.deliverable,
      taskDefinitionHash: taskDefinitionHash(task),
    },
  });
  emit(state, 'task.claimed', [task.id], actor);
  return token;
}

export function basisOf(state: State): Record<string, number> {
  return {
    'need:R1': state.need.version,
    'condition:storage': state.condition.version,
    ...Object.fromEntries(
      ['root', 'query', 'consumer'].map((id) => [
        `task:${id}`,
        taskOf(state, id).version,
      ]),
    ),
  };
}

export async function propose(store: Store, id: string): Promise<void> {
  await store.update((state) => {
    assert.ok(!state.changes[id]);
    const current = taskOf(state, 'query');
    assert.equal(current.status, 'ready');
    const extra: Task = {
      ...structuredClone(current),
      id: 'statistics',
      version: 1,
      title: '高级筛选与统计',
      deliverable: 'optional-statistics',
      dependencies: ['query'],
      priority: 1,
      status: 'blocked',
    };
    const added = [extra];
    const edited = {
      ...structuredClone(current),
      title: '基础查询',
      version: current.version + 1,
    };
    if (state.condition.writers > 1) {
      added.push({
        ...structuredClone(current),
        id: 'concurrency',
        version: 1,
        title: '明确并验证并发一致性方案',
        deliverable: 'verified-concurrency-design',
        dependencies: [],
      });
      edited.dependencies.push('concurrency');
      edited.status = 'blocked';
    }
    state.changes[id] = {
      id,
      status: 'proposed',
      reason: '保留下游需要的基础查询，将扩展工作独立安排',
      basis: basisOf(state),
      edited,
      added,
      review: null,
    };
    emit(state, 'change.proposed', ['root', 'query', 'consumer'], id);
  });
}

export async function review(store: Store, id: string): Promise<void> {
  await store.update((state) => {
    const change = state.changes[id];
    assert.ok(change);
    assert.equal(change.status, 'proposed');
    assert.deepEqual(change.basis, basisOf(state));
    assert.equal(change.edited.deliverable, taskOf(state, 'query').deliverable);
    assert.ok(
      change.added.every(
        (task) => task.need === state.need.id && task.parent === 'root',
      ),
    );
    assert.deepEqual(taskOf(state, 'consumer').dependencies, ['query']);
    assert.equal(
      change.edited.dependencies.includes('concurrency'),
      state.condition.writers > 1,
    );
    change.review = {
      actor: 'reviewer',
      checks: ['需求来源保留', '下游交付保留', '并发条件响应', '依据版本一致'],
      contentHash: changeContentHash(change),
    };
    change.status = 'approved';
    emit(state, 'change.approved', ['query', 'consumer'], id);
  });
}

export async function observeMultipleWriters(store: Store): Promise<void> {
  await store.update((state) => {
    // Recording an observation is a predefined control operation, not an LLM judgment.
    state.condition = {
      ...state.condition,
      writers: 2,
      version: state.condition.version + 1,
    };
    emit(state, 'condition.changed', ['query', 'consumer'], '发现两个写入者');
  });
}

export async function applyChange(
  store: Store,
  id: string,
  guard: 'task-only' | 'all-basis',
): Promise<'stale' | 'applied'> {
  return store.update((state) => {
    const change = state.changes[id];
    assert.ok(change?.review);
    assert.equal(change.status, 'approved');
    if (change.review.contentHash !== changeContentHash(change)) {
      change.status = 'stale';
      emit(
        state,
        'change.stale',
        ['query', 'consumer'],
        `${id}:提案内容已变更`,
      );
      return 'stale';
    }
    const current = basisOf(state);
    const keys =
      guard === 'task-only' ? ['task:query'] : Object.keys(change.basis);
    if (keys.some((key) => current[key] !== change.basis[key])) {
      change.status = 'stale';
      emit(state, 'change.stale', ['query', 'consumer'], id);
      return 'stale';
    }
    for (const task of change.added) assert.ok(!state.tasks[task.id]);
    state.tasks.query = structuredClone(change.edited);
    for (const task of change.added)
      state.tasks[task.id] = structuredClone(task);
    change.status = 'applied';
    emit(state, 'change.applied', ['root', 'query', 'consumer'], id);
    return 'applied';
  });
}

export async function expireExecution(
  store: Store,
  now: number,
): Promise<void> {
  await store.update((state) => {
    const task = taskOf(state, 'query');
    assert.ok(task.claim && task.claim.until < now);
    const execution = state.executions.find(
      (item) => item.id === task.claim?.token,
    );
    assert.ok(execution);
    execution.status = 'unknown';
    task.claim = null;
    task.status = 'blocked';
    task.version += 1;
    emit(
      state,
      'execution.interrupted',
      ['query', 'consumer'],
      '结果未知，先核实已有成果',
    );
  });
}

export async function acceptRecoveredArtifact(
  store: Store,
  token: string,
  expectedBasis: Record<string, number>,
): Promise<void> {
  const bytes = await readFile(join(store.directory, 'artifact.json'));
  const artifact = JSON.parse(bytes.toString('utf8')) as {
    task: string;
    execution: string;
    contract: string;
    items: unknown[];
  };
  assert.equal(artifact.task, 'query');
  assert.equal(artifact.execution, token);
  assert.equal(artifact.contract, 'basic-query');
  assert.deepEqual(artifact.items, []);
  const artifactHash = createHash('sha256').update(bytes).digest('hex');
  await store.update((state) => {
    assert.deepEqual(basisOf(state), expectedBasis);
    const execution = state.executions.find((item) => item.id === token);
    assert.equal(execution?.status, 'unknown');
    assert.ok(execution);
    assert.equal(
      execution.input.needVersion,
      state.need.version,
      'Execution need basis is stale',
    );
    assert.equal(
      execution.input.conditionVersion,
      state.condition.version,
      'Execution condition basis is stale',
    );
    const task = taskOf(state, 'query');
    assert.equal(task.status, 'blocked');
    assert.equal(execution.input.deliverable, task.deliverable);
    assert.equal(
      execution.input.taskDefinitionHash,
      taskDefinitionHash(task),
      'Execution task definition is stale',
    );
    assert.ok(
      dependenciesMet(state, task),
      'Current dependencies are not satisfied',
    );
    task.status = 'completed';
    task.version += 1;
    state.acceptances.push({
      task: task.id,
      execution: token,
      artifactHash,
      basis: expectedBasis,
      conclusion: '接手者核实成果后确认需求满足；原执行结果保持未知',
    });
    emit(state, 'task.completed', ['query', 'consumer'], '恢复后验收已有成果');
  });
}

export function assertActiveClaim(
  state: State,
  actor: string,
  token: string,
  now: number,
): void {
  const task = taskOf(state, 'query');
  assert.ok(task.claim, 'No active claim');
  assert.equal(task.claim.actor, actor);
  assert.equal(task.claim.token, token, 'Old execution token rejected');
  assert.ok(task.claim.until >= now, 'Claim has expired');
  assert.equal(task.status, 'running');
}

export async function processDelivery(
  store: Store,
  eventId: string,
  actor: string,
  injectFailure = false,
): Promise<'failed' | 'processed' | 'duplicate'> {
  return store.update((state) => {
    const delivery = state.deliveries.find(
      (item) => item.event === eventId && item.actor === actor,
    );
    assert.ok(delivery);
    if (delivery.status === 'processed') return 'duplicate';
    const event = state.events.find((item) => item.id === eventId);
    assert.ok(event);
    try {
      if (injectFailure)
        throw new Error('Injected handler failure before evaluation');
      const outcomes = event.affected.map((id) => {
        const task = taskOf(state, id);
        return `${id}:${dependenciesMet(state, task) ? 'dependencies-met' : 'blocked'}`;
      });
      state.handling.push({
        event: eventId,
        actor,
        status: 'succeeded',
        result: outcomes.join(','),
      });
      delivery.status = 'processed';
      return 'processed';
    } catch (error) {
      state.handling.push({
        event: eventId,
        actor,
        status: 'failed',
        result: String(error),
      });
      return 'failed';
    }
  });
}
