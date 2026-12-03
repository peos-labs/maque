// Verify provenance and structure of saved Agent outputs. This does not rerun
// a language model or determine whether its semantic judgments are correct.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

interface Fact {
  id: string;
  kind: string;
  source?: { commit?: string; path?: string; sha256?: string; quote?: string };
}
interface Task {
  id: string;
  parent: string | null;
  need: string;
  dependsOn: string[];
  contribution: string;
}
interface Round {
  id: string;
  unknownRefs: string[];
  createdTasks: string[];
  tasks?: Task[];
  impact: { reviewState: string; notificationsSent?: boolean };
}

const here = fileURLToPath(new URL('./', import.meta.url));
const root = resolve(here, '../..');
const args = process.argv.slice(2);
assert.ok(args.length === 0 || (args.length === 2 && args[0] === '--output'));
const output = resolve(args[1] ?? join(root, '.artifacts/task-semantics'));
const names = [
  'inputs.json',
  'analysis.json',
  'candidates.json',
  'reviews.json',
];
const raw = await Promise.all(
  names.map((name) => readFile(join(here, name), 'utf8')),
);
const [inputs, analysis, candidates, reviews] = raw.map((value) =>
  JSON.parse(value),
) as [
  {
    facts: Fact[];
    rootNeed: { id: string };
    actor: {
      independentReview: boolean;
      blindEvaluation: boolean;
      additionalModelCalls: number;
    };
  },
  { independent: boolean; rounds: Round[] },
  { candidates: { id: string; kind: string }[] },
  {
    independent: boolean;
    blind: boolean;
    reviews: {
      candidate: string;
      decision: string;
      findings: string[];
      requiredFollowUp: string;
    }[];
  },
];
const checks: string[] = [];
function check(name: string, action: () => void): void {
  action();
  checks.push(name);
  console.log(`PASS ${name}`);
}
function unique(values: string[]): void {
  assert.equal(new Set(values).size, values.length);
}
function noCycles(tasks: Task[], edges: (task: Task) => string[]): void {
  const map = new Map(tasks.map((task) => [task.id, task]));
  const done = new Set<string>();
  const active = new Set<string>();
  function visit(id: string): void {
    if (done.has(id)) return;
    assert.ok(!active.has(id), `Cycle at ${id}`);
    const task = map.get(id);
    assert.ok(task, `Missing task ${id}`);
    active.add(id);
    for (const other of edges(task)) visit(other);
    active.delete(id);
    done.add(id);
  }
  for (const task of tasks) visit(task.id);
}

check('方法记录明确为单 Agent、同上下文自检', () => {
  assert.equal(inputs.actor.independentReview, false);
  assert.equal(inputs.actor.blindEvaluation, false);
  assert.equal(inputs.actor.additionalModelCalls, 0);
  assert.equal(analysis.independent, false);
  assert.equal(reviews.independent, false);
  assert.equal(reviews.blind, false);
});

check('事实、实验输入和未知项具有唯一标识及明确分类', () => {
  unique(inputs.facts.map((fact) => fact.id));
  const kinds = new Set([
    'repository-observation',
    'bounded-experimental-evidence',
    'conversation-direction',
    'injected-scenario',
    'unknown',
  ]);
  assert.ok(inputs.facts.every((fact) => kinds.has(fact.kind)));
});

check('仓库证据的固定提交、完整文件哈希和摘录相符', () => {
  for (const fact of inputs.facts.filter((item) =>
    ['repository-observation', 'bounded-experimental-evidence'].includes(
      item.kind,
    ),
  )) {
    const source = fact.source;
    assert.ok(source?.commit && source.path && source.sha256 && source.quote);
    assert.match(source.commit, /^[a-f0-9]{40}$/);
    const bytes = execFileSync(
      'git',
      ['show', `${source.commit}:${source.path}`],
      { cwd: root },
    );
    assert.equal(
      createHash('sha256').update(bytes).digest('hex'),
      source.sha256,
    );
    assert.ok(bytes.toString('utf8').includes(source.quote));
  }
});

check('会话方向有原文摘录，注入情景和未知项未冒充仓库观测', () => {
  for (const fact of inputs.facts) {
    if (fact.kind === 'conversation-direction') assert.ok(fact.source?.quote);
    if (fact.kind === 'injected-scenario' || fact.kind === 'unknown')
      assert.equal(fact.source?.commit, undefined);
  }
});

const ids = new Set(inputs.facts.map((fact) => fact.id));
check('分析、提案和复核的依据引用均存在', () => {
  const keys = new Set(['inputRefs', 'unknownRefs', 'reusedEvidence', 'basis']);
  function inspect(value: unknown): void {
    if (Array.isArray(value)) return value.forEach(inspect);
    if (value === null || typeof value !== 'object') return;
    for (const [key, item] of Object.entries(value)) {
      if (keys.has(key)) {
        assert.ok(Array.isArray(item));
        for (const id of item)
          assert.ok(
            typeof id === 'string' && ids.has(id),
            `Unknown evidence: ${id}`,
          );
      } else inspect(item);
    }
  }
  inspect(analysis);
  inspect(candidates);
  inspect(reviews);
});

check('每轮显式保留的未知项均引用未知记录', () => {
  const unknown = new Set(
    inputs.facts
      .filter((fact) => fact.kind === 'unknown')
      .map((fact) => fact.id),
  );
  for (const round of analysis.rounds)
    assert.ok(round.unknownRefs.every((id) => unknown.has(id)));
});

const snapshots = analysis.rounds.flatMap((round) =>
  round.tasks ? [round.tasks] : [],
);
check('任务字段和关系引用齐全', () => {
  unique(analysis.rounds.map((round) => round.id));
  assert.ok(snapshots.length > 0);
  for (const tasks of snapshots) {
    unique(tasks.map((task) => task.id));
    const taskIds = new Set(tasks.map((task) => task.id));
    assert.equal(tasks.filter((task) => task.parent === null).length, 1);
    for (const task of tasks) {
      assert.equal(task.need, inputs.rootNeed.id);
      assert.ok(task.contribution.trim());
      if (task.parent !== null) assert.ok(taskIds.has(task.parent));
      for (const dependency of task.dependsOn)
        assert.ok(taskIds.has(dependency));
    }
  }
});

check('父子关系没有循环', () => {
  for (const tasks of snapshots)
    noCycles(tasks, (task) => (task.parent === null ? [] : [task.parent]));
});
check('前置依赖没有循环', () => {
  for (const tasks of snapshots) noCycles(tasks, (task) => task.dependsOn);
});

check('展开记录指向当轮新增的子任务，复用证据轮不伪造新任务', () => {
  const seen = new Set(
    snapshots[0]!.filter((task) => task.parent === null).map((task) => task.id),
  );
  for (const round of analysis.rounds) {
    unique(round.createdTasks);
    for (const id of round.createdTasks) {
      assert.ok(!seen.has(id));
      assert.ok(
        round.tasks?.some((task) => task.id === id && task.parent !== null),
      );
    }
    for (const task of round.tasks ?? []) seen.add(task.id);
  }
});

check('每个候选提案都有可追溯复核，未按预设答案给语义打分', () => {
  const candidateIds = candidates.candidates.map((candidate) => candidate.id);
  unique(candidateIds);
  unique(reviews.reviews.map((review) => review.candidate));
  assert.deepEqual(
    [...reviews.reviews.map((review) => review.candidate)].sort(),
    [...candidateIds].sort(),
  );
  for (const review of reviews.reviews) {
    assert.ok(
      ['accept-for-exploration', 'revise', 'reject'].includes(review.decision),
    );
    assert.ok(review.findings.length > 0 && review.requiredFollowUp.trim());
  }
});

check('探索安排保持为提案，没有记录实际发送通知', () => {
  for (const round of analysis.rounds) {
    assert.equal(round.impact.reviewState, 'proposal-only');
    assert.notEqual(round.impact.notificationsSent, true);
  }
});

const sourceHashes: Record<string, string> = {};
for (const name of [...names, 'verify.ts']) {
  sourceHashes[name] = createHash('sha256')
    .update(await readFile(join(here, name)))
    .digest('hex');
}
await mkdir(output, { recursive: true });
await writeFile(
  join(output, 'verification.json'),
  `${JSON.stringify(
    {
      checkedAt: new Date().toISOString(),
      runtime: {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
      },
      method: 'structural-and-provenance-check-only',
      semanticModelRerun: false,
      independentReview: false,
      checks,
      sourceHashes,
      limitations: [
        'Does not determine semantic correctness or impact completeness.',
        'Saved outputs were authored and reviewed by the same current assistant, with full case context.',
        'Re-running this command validates saved records and does not call a model.',
      ],
    },
    null,
    2,
  )}\n`,
);
console.log(
  `Verified ${checks.length} structural/provenance checks. ${output}`,
);
