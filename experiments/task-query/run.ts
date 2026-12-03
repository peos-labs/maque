import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { queryTasks } from './query.ts';
import type { Row, Snapshot, Task } from './query.ts';

// Mutable fixture data is used to inject observed changes between snapshots.
interface Input extends Omit<
  Snapshot,
  'tasks' | 'conditions' | 'needs' | 'proposals'
> {
  revision: number;
  tasks: { -readonly [K in keyof Task]: Task[K] }[];
  conditions: {
    id: string;
    revision: number;
    state: 'satisfied' | 'unsatisfied' | 'unknown';
  }[];
  needs: { id: string; revision: number; state: 'active' | 'withdrawn' }[];
  proposals: Snapshot['proposals'];
}
function task(id: string, extra: Partial<Task> = {}): Task {
  return {
    id,
    title: id,
    definitionRevision: 1,
    parent: 'root',
    need: { id: 'R1', revision: 1 },
    priority: 1,
    phase: 'open',
    dependencies: [],
    conditions: [],
    acceptedDefinitionRevision: null,
    currentExecution: null,
    ...extra,
  };
}
function fixture(): Input {
  return {
    revision: 1,
    needs: [{ id: 'R1', revision: 1, state: 'active' }],
    conditions: [{ id: 'C1', revision: 1, state: 'satisfied' }],
    tasks: [
      task('root', {
        parent: null,
        priority: 0,
        dependencies: [{ id: 'blocked-high', revision: 1 }],
      }),
      task('running', {
        conditions: [{ id: 'C1', revision: 1 }],
        currentExecution: {
          id: 'EX1',
          actor: 'agent-a',
          state: 'running',
          inputDefinitionRevision: 1,
        },
      }),
      task('blocked-high', {
        priority: 100,
        dependencies: [{ id: 'prerequisite', revision: 1 }],
      }),
      task('ready-query', {
        priority: 10,
        conditions: [{ id: 'C1', revision: 1 }],
      }),
      task('prerequisite', { priority: 5 }),
      task('unknown', {
        currentExecution: {
          id: 'EX2',
          actor: 'agent-b',
          state: 'unknown',
          inputDefinitionRevision: 1,
        },
      }),
      task('paused', { phase: 'paused', priority: 90 }),
      task('done', { phase: 'completed', acceptedDefinitionRevision: 1 }),
      task('cancelled', { phase: 'cancelled', priority: 0 }),
    ],
    proposals: [
      {
        id: 'P1',
        task: 'ready-query',
        baseDefinitionRevision: 1,
        status: 'pending-review',
        summary: '提议把优先级提高到 999，尚未生效',
      },
      {
        id: 'P2',
        task: 'future-task',
        baseDefinitionRevision: null,
        status: 'approved-awaiting-apply',
        summary: '新任务已批准但未应用',
      },
    ],
  };
}
function edit(input: Input, id: string): Input['tasks'][number] {
  const found = input.tasks.find((item) => item.id === id);
  assert.ok(found, id);
  return found;
}
function row(input: Snapshot, id: string): Row {
  const found = queryTasks(input).rows.find((item) => item.id === id);
  assert.ok(found, id);
  return found;
}
function issue(input: Snapshot, id: string, code: string): boolean {
  return row(input, id).issues.some((item) => item.code === code);
}
const checks: { name: string; status: 'passed' }[] = [];
function check(name: string, run: () => void): void {
  run();
  checks.push({ name, status: 'passed' });
  console.log(`PASS ${name}`);
}
function freeze(value: unknown): void {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
}

check('Q01 只按优先级会误把受阻任务放在执行中之前（对照）', () => {
  const input = fixture();
  const naive = [...input.tasks].sort((a, b) => b.priority - a.priority);
  assert.equal(naive[0]?.id, 'blocked-high');
  assert.equal(queryTasks(input).rows[0]?.id, 'running');
});
check('Q02 执行中置顶，可执行任务再按优先级排列', () => {
  const result = queryTasks(fixture());
  assert.deepEqual(result.readyIds, ['ready-query', 'prerequisite']);
  assert.deepEqual(
    result.rows.map((item) => item.group),
    [
      'running',
      'ready',
      'ready',
      'attention',
      'blocked',
      'blocked',
      'paused',
      'history',
      'history',
    ],
  );
  assert.equal(result.snapshotRevision, 1);
});
check('Q03 高优先级不绕过前置工作，父子关系不自动充当前置依赖', () => {
  const input = fixture();
  assert.equal(row(input, 'blocked-high').group, 'blocked');
  assert.ok(issue(input, 'blocked-high', 'dependency-not-current'));
  assert.equal(row(input, 'prerequisite').group, 'ready');
  assert.equal(row(input, 'root').group, 'blocked');
});
check('Q04 未生效提案单独展示，不改优先级或创建有效任务', () => {
  const input = fixture();
  assert.equal(row(input, 'ready-query').priority, 10);
  assert.equal(row(input, 'ready-query').proposals[0]?.basisStale, false);
  assert.equal(
    queryTasks(input).rows.some((item) => item.id === 'future-task'),
    false,
  );
  assert.equal(queryTasks(input).proposals.length, 2);
  edit(input, 'ready-query').definitionRevision += 1;
  assert.equal(row(input, 'ready-query').proposals[0]?.basisStale, true);
});
check('Q05 未知条件和已知不满足分别说明，均不进入可执行清单', () => {
  const input = fixture();
  input.conditions[0]!.state = 'unknown';
  assert.ok(issue(input, 'ready-query', 'condition-unknown'));
  assert.equal(row(input, 'ready-query').group, 'blocked');
  input.conditions[0]!.state = 'unsatisfied';
  assert.ok(issue(input, 'ready-query', 'condition-unsatisfied'));
});
check('Q06 条件版本变化需要重新评价，执行中的事实保留', () => {
  const input = fixture();
  edit(input, 'running').conditions = [{ id: 'C1', revision: 1 }];
  input.conditions[0]!.revision = 2;
  input.revision = 2;
  assert.equal(row(input, 'ready-query').group, 'blocked');
  assert.ok(issue(input, 'ready-query', 'condition-revised'));
  assert.equal(row(input, 'running').group, 'running');
  assert.ok(issue(input, 'running', 'condition-revised'));
});
check('Q07 已完成前置的验收不对应当前定义时，不释放下游', () => {
  const input = fixture();
  edit(input, 'ready-query').dependencies = [{ id: 'done', revision: 2 }];
  edit(input, 'done').definitionRevision = 2;
  assert.equal(row(input, 'done').completionCurrent, false);
  assert.equal(row(input, 'ready-query').group, 'blocked');
  assert.ok(issue(input, 'done', 'acceptance-not-current'));
  edit(input, 'done').acceptedDefinitionRevision = 2;
  assert.equal(row(input, 'ready-query').group, 'ready');
});
check('Q08 已完成链条中的依据变化会传递到下游，保留历史状态', () => {
  const input = fixture();
  edit(input, 'done').conditions = [{ id: 'C1', revision: 1 }];
  input.tasks.push(
    task('done-later', {
      phase: 'completed',
      acceptedDefinitionRevision: 1,
      dependencies: [{ id: 'done', revision: 1 }],
    }),
  );
  edit(input, 'ready-query').conditions = [];
  edit(input, 'ready-query').dependencies = [{ id: 'done-later', revision: 1 }];
  input.conditions[0]!.revision = 2;
  assert.equal(row(input, 'done').group, 'history');
  assert.equal(row(input, 'done').phase, 'completed');
  assert.equal(row(input, 'done-later').completionCurrent, false);
  assert.equal(row(input, 'ready-query').group, 'blocked');
});
check('Q09 前置完成与重新打开都由新快照重新计算，无须改写下游状态', () => {
  const input = fixture();
  const childBefore = JSON.stringify(edit(input, 'blocked-high'));
  edit(input, 'prerequisite').phase = 'completed';
  edit(input, 'prerequisite').acceptedDefinitionRevision = 1;
  input.revision = 2;
  assert.equal(queryTasks(input).readyIds[0], 'blocked-high');
  edit(input, 'prerequisite').phase = 'open';
  input.revision = 3;
  assert.equal(row(input, 'blocked-high').group, 'blocked');
  assert.equal(JSON.stringify(edit(input, 'blocked-high')), childBefore);
});
check('Q10 需求版本变化使旧依据待复核，历史完成不自动重写', () => {
  const input = fixture();
  input.needs[0]!.revision = 2;
  assert.deepEqual(queryTasks(input).readyIds, []);
  assert.ok(issue(input, 'ready-query', 'need-revised'));
  assert.equal(row(input, 'done').phase, 'completed');
  assert.equal(row(input, 'done').completionCurrent, false);
});
check('Q11 执行结果未知不自动重做，定义改变的执行提示复核', () => {
  const input = fixture();
  assert.equal(row(input, 'unknown').group, 'attention');
  assert.ok(!queryTasks(input).readyIds.includes('unknown'));
  edit(input, 'running').definitionRevision = 2;
  assert.equal(row(input, 'running').group, 'running');
  assert.ok(issue(input, 'running', 'execution-definition-revised'));
});
check('Q12 暂停、取消和完成不因依赖满足自动变成待执行', () => {
  const input = fixture();
  assert.equal(row(input, 'paused').group, 'paused');
  assert.equal(row(input, 'cancelled').group, 'history');
  assert.equal(row(input, 'done').group, 'history');
  assert.equal(row(input, 'done').completionCurrent, true);
  edit(input, 'done').currentExecution = {
    id: 'EX3',
    actor: 'agent-c',
    state: 'running',
    inputDefinitionRevision: 1,
  };
  assert.equal(row(input, 'done').group, 'running');
  assert.equal(row(input, 'done').completionCurrent, false);
  assert.ok(issue(input, 'done', 'running-phase-conflict'));
});
check('Q13 缺失引用和关系循环阻止相关任务，不遮蔽其他可执行工作', () => {
  const input = fixture();
  edit(input, 'blocked-high').dependencies = [{ id: 'missing', revision: 1 }];
  assert.ok(issue(input, 'blocked-high', 'dependency-missing'));
  edit(input, 'blocked-high').dependencies = [{ id: 'root', revision: 1 }];
  assert.ok(issue(input, 'blocked-high', 'dependency-cycle'));
  assert.ok(queryTasks(input).readyIds.includes('ready-query'));
  edit(input, 'paused').parent = 'paused';
  assert.ok(issue(input, 'paused', 'parent-cycle'));
  edit(input, 'paused').parent = 'missing-parent';
  assert.ok(issue(input, 'paused', 'parent-missing'));
});
check('Q14 同优先级顺序稳定，输入排列与对象冻结不改变结果', () => {
  const input = fixture();
  edit(input, 'prerequisite').priority = 10;
  const before = JSON.stringify(input);
  const expected = queryTasks(input).rows.map((item) => item.id);
  const reversed = structuredClone(input);
  reversed.tasks.reverse();
  assert.deepEqual(
    queryTasks(reversed).rows.map((item) => item.id),
    expected,
  );
  freeze(input);
  const result = queryTasks(input);
  assert.equal(JSON.stringify(input), before);
  assert.deepEqual(result.readyIds, ['prerequisite', 'ready-query']);
});
check('Q15 重复标识、无效版本和不可排序优先级明确拒绝', () => {
  const duplicate = fixture();
  duplicate.tasks.push(task('ready-query'));
  assert.throws(() => queryTasks(duplicate), /duplicate id/);
  for (const value of [NaN, Infinity, -Infinity]) {
    const input = fixture();
    edit(input, 'ready-query').priority = value;
    assert.throws(() => queryTasks(input), /Invalid task priority/);
  }
  const revision = fixture();
  revision.conditions[0]!.revision = 0;
  assert.throws(() => queryTasks(revision), /invalid revision/i);
  const ref = fixture();
  edit(ref, 'ready-query').dependencies = [
    { id: 'done', revision: 1 },
    { id: 'done', revision: 1 },
  ];
  assert.throws(() => queryTasks(ref), /duplicate id/);
});
check('Q16 下游固定的前置定义版本改变后必须重新评价', () => {
  const input = fixture();
  edit(input, 'ready-query').dependencies = [{ id: 'done', revision: 1 }];
  edit(input, 'done').definitionRevision = 2;
  edit(input, 'done').acceptedDefinitionRevision = 2;
  assert.ok(issue(input, 'ready-query', 'dependency-revised'));
  assert.equal(row(input, 'ready-query').group, 'blocked');
});

const here = fileURLToPath(new URL('./', import.meta.url));
const args = process.argv.slice(2);
assert.ok(args.length === 0 || (args.length === 2 && args[0] === '--output'));
const output = resolve(args[1] ?? '.artifacts/task-query');
await mkdir(output, { recursive: true });
const before = fixture();
const after = fixture();
edit(after, 'prerequisite').phase = 'completed';
edit(after, 'prerequisite').acceptedDefinitionRevision = 1;
after.revision = 2;
const conditionChanged = fixture();
conditionChanged.conditions[0]!.revision = 2;
conditionChanged.revision = 3;
const hashes: Record<string, string> = {};
for (const name of ['query.ts', 'run.ts'])
  hashes[name] = createHash('sha256')
    .update(await readFile(join(here, name)))
    .digest('hex');
await writeFile(
  join(output, 'examples.json'),
  `${JSON.stringify(
    {
      before: { input: before, output: queryTasks(before) },
      prerequisiteCompleted: { input: after, output: queryTasks(after) },
      conditionRevised: {
        input: conditionChanged,
        output: queryTasks(conditionChanged),
      },
    },
    null,
    2,
  )}\n`,
);
await writeFile(
  join(output, 'summary.json'),
  `${JSON.stringify(
    {
      checkedAt: new Date().toISOString(),
      runtime: {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
      },
      policy: 'task-query-experiment-v1',
      checks,
      sourceHashes: hashes,
      limitations: [
        'Candidate read projection only; no SDK export, writes, claims or task execution.',
        'Caller must provide an effective, coherent snapshot; filesystem and transaction guarantees are not verified here.',
        'Readiness covers declared needs, conditions and task dependencies only; no semantic completeness, authorization or resource reservation guarantee.',
        'Running execution remains visible despite issues; returned rows do not automatically stop or preempt work.',
        'Completed-history validity uses a conservative current-reference policy, not a universal historical artifact compatibility decision.',
        'No multi-agent semantic evaluation or large-scale performance benchmark.',
      ],
    },
    null,
    2,
  )}\n`,
);
console.log(`Completed ${checks.length} behavioral checks. ${output}`);
