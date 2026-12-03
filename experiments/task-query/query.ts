// Experimental read projection. These are not SDK or persistence contracts.
export interface Ref {
  readonly id: string;
  readonly revision: number;
}

export interface Task {
  readonly id: string;
  readonly title: string;
  readonly definitionRevision: number;
  readonly parent: string | null;
  readonly need: Ref;
  readonly priority: number;
  readonly phase: 'open' | 'paused' | 'completed' | 'cancelled';
  readonly dependencies: readonly Ref[];
  readonly conditions: readonly Ref[];
  readonly acceptedDefinitionRevision: number | null;
  readonly currentExecution: {
    readonly id: string;
    readonly actor: string;
    readonly state: 'running' | 'unknown';
    readonly inputDefinitionRevision: number;
  } | null;
}

export interface Proposal {
  readonly id: string;
  readonly task: string;
  readonly baseDefinitionRevision: number | null;
  readonly status: 'pending-review' | 'approved-awaiting-apply';
  readonly summary: string;
}

export interface Snapshot {
  readonly revision: number;
  readonly needs: readonly {
    readonly id: string;
    readonly revision: number;
    readonly state: 'active' | 'withdrawn';
  }[];
  readonly conditions: readonly {
    readonly id: string;
    readonly revision: number;
    readonly state: 'satisfied' | 'unsatisfied' | 'unknown';
  }[];
  readonly tasks: readonly Task[];
  readonly proposals: readonly Proposal[];
}

export const groupOrder = [
  'running',
  'ready',
  'attention',
  'blocked',
  'paused',
  'history',
] as const;
export type Group = (typeof groupOrder)[number];
export interface Issue {
  readonly code: string;
  readonly subject: string;
  readonly cause?: string;
}
export interface Row {
  readonly id: string;
  readonly title: string;
  readonly definitionRevision: number;
  readonly priority: number;
  readonly phase: Task['phase'];
  readonly group: Group;
  readonly issues: readonly Issue[];
  readonly completionCurrent: boolean | null;
  readonly currentExecution: Task['currentExecution'];
  readonly proposals: readonly {
    readonly id: string;
    readonly status: Proposal['status'];
    readonly basisStale: boolean;
  }[];
}

function requireValue(condition: unknown, message: string): asserts condition {
  if (!condition) throw new TypeError(message);
}
function revision(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}
function index<T extends { readonly id: string; readonly revision?: number }>(
  items: readonly T[],
  label: string,
): Map<string, T> {
  const result = new Map<string, T>();
  for (const item of items) {
    requireValue(
      typeof item.id === 'string' && item.id.trim(),
      `${label}: empty id`,
    );
    requireValue(!result.has(item.id), `${label}: duplicate id ${item.id}`);
    if (item.revision !== undefined)
      requireValue(revision(item.revision), `${label}: invalid revision`);
    result.set(item.id, item);
  }
  return result;
}
function validateRefs(refs: readonly Ref[], label: string): void {
  index(refs, label);
  for (const ref of refs)
    requireValue(revision(ref.revision), `${label}: invalid revision`);
}

function cycleMembers(
  tasks: Map<string, Task>,
  edges: (task: Task) => readonly string[],
): Set<string> {
  const cycles = new Set<string>();
  const finished = new Set<string>();
  const stack: string[] = [];
  const position = new Map<string, number>();
  function visit(id: string): void {
    const start = position.get(id);
    if (start !== undefined) {
      for (const member of stack.slice(start)) cycles.add(member);
      return;
    }
    if (finished.has(id)) return;
    const task = tasks.get(id);
    if (!task) return; // Missing references are reported against the affected task.
    position.set(id, stack.length);
    stack.push(id);
    for (const target of edges(task)) visit(target);
    stack.pop();
    position.delete(id);
    finished.add(id);
  }
  for (const id of tasks.keys()) visit(id);
  return cycles;
}

export function queryTasks(snapshot: Snapshot): {
  readonly snapshotRevision: number;
  readonly policy: 'task-query-experiment-v1';
  readonly rows: readonly Row[];
  readonly readyIds: readonly string[];
  readonly proposals: readonly Proposal[];
} {
  requireValue(revision(snapshot.revision), 'Invalid snapshot revision');
  const needs = index(snapshot.needs, 'needs');
  const conditions = index(snapshot.conditions, 'conditions');
  const tasks = index(snapshot.tasks, 'tasks');
  index(snapshot.proposals, 'proposals');
  for (const need of needs.values()) {
    requireValue(revision(need.revision), 'Invalid need revision');
    requireValue(
      ['active', 'withdrawn'].includes(need.state),
      'Invalid need state',
    );
  }
  for (const condition of conditions.values()) {
    requireValue(revision(condition.revision), 'Invalid condition revision');
    requireValue(
      ['satisfied', 'unsatisfied', 'unknown'].includes(condition.state),
      'Invalid condition state',
    );
  }
  for (const task of tasks.values()) {
    requireValue(
      revision(task.definitionRevision),
      `Invalid task revision: ${task.id}`,
    );
    requireValue(
      typeof task.title === 'string' && task.title.trim(),
      `Empty task title: ${task.id}`,
    );
    requireValue(
      Number.isFinite(task.priority),
      `Invalid task priority: ${task.id}`,
    );
    requireValue(
      task.parent === null ||
        (typeof task.parent === 'string' && task.parent.trim()),
      `Invalid parent: ${task.id}`,
    );
    requireValue(
      ['open', 'paused', 'completed', 'cancelled'].includes(task.phase),
      `Invalid task phase: ${task.id}`,
    );
    validateRefs([task.need], `${task.id}:need`);
    validateRefs(task.dependencies, `${task.id}:dependencies`);
    validateRefs(task.conditions, `${task.id}:conditions`);
    requireValue(
      task.acceptedDefinitionRevision === null ||
        revision(task.acceptedDefinitionRevision),
      `Invalid acceptance: ${task.id}`,
    );
    requireValue(
      task.currentExecution === null ||
        typeof task.currentExecution === 'object',
      `Invalid execution: ${task.id}`,
    );
    if (task.currentExecution) {
      requireValue(
        ['running', 'unknown'].includes(task.currentExecution.state),
        `Invalid execution state: ${task.id}`,
      );
      requireValue(
        typeof task.currentExecution.id === 'string' &&
          task.currentExecution.id.trim(),
        `Empty execution id: ${task.id}`,
      );
      requireValue(
        typeof task.currentExecution.actor === 'string' &&
          task.currentExecution.actor.trim(),
        `Empty execution actor: ${task.id}`,
      );
      requireValue(
        revision(task.currentExecution.inputDefinitionRevision),
        `Invalid execution revision: ${task.id}`,
      );
    }
  }
  for (const proposal of snapshot.proposals) {
    requireValue(
      typeof proposal.task === 'string' && proposal.task.trim(),
      'Empty proposal target',
    );
    requireValue(
      ['pending-review', 'approved-awaiting-apply'].includes(proposal.status),
      'Invalid proposal state',
    );
    requireValue(
      proposal.baseDefinitionRevision === null ||
        revision(proposal.baseDefinitionRevision),
      'Invalid proposal base',
    );
  }

  const parentCycles = cycleMembers(tasks, (task) =>
    task.parent === null ? [] : [task.parent],
  );
  const dependencyCycles = cycleMembers(tasks, (task) =>
    task.dependencies.map((ref) => ref.id),
  );
  const lineageMemo = new Map<string, readonly Issue[]>();
  function lineage(task: Task): readonly Issue[] {
    const cached = lineageMemo.get(task.id);
    if (cached) return cached;
    let issues: readonly Issue[] = [];
    if (parentCycles.has(task.id))
      issues = [{ code: 'parent-cycle', subject: task.id }];
    else if (task.parent !== null) {
      const parent = tasks.get(task.parent);
      issues = parent
        ? lineage(parent)
        : [{ code: 'parent-missing', subject: task.parent }];
    }
    lineageMemo.set(task.id, issues);
    return issues;
  }
  function basics(task: Task): Issue[] {
    const issues: Issue[] = [...lineage(task)];
    const need = needs.get(task.need.id);
    if (!need) issues.push({ code: 'need-missing', subject: task.need.id });
    else {
      if (need.revision !== task.need.revision)
        issues.push({ code: 'need-revised', subject: need.id });
      if (need.state !== 'active')
        issues.push({ code: 'need-withdrawn', subject: need.id });
    }
    for (const ref of task.conditions) {
      const condition = conditions.get(ref.id);
      if (!condition)
        issues.push({ code: 'condition-missing', subject: ref.id });
      else {
        if (condition.revision !== ref.revision)
          issues.push({ code: 'condition-revised', subject: ref.id });
        if (condition.state !== 'satisfied')
          issues.push({
            code: `condition-${condition.state}`,
            subject: ref.id,
          });
      }
    }
    if (dependencyCycles.has(task.id))
      issues.push({ code: 'dependency-cycle', subject: task.id });
    return issues;
  }

  const completedMemo = new Map<string, readonly Issue[]>();
  function completionIssues(task: Task): readonly Issue[] {
    const cached = completedMemo.get(task.id);
    if (cached) return cached;
    const issues = basics(task);
    if (task.phase !== 'completed')
      issues.push({ code: 'not-completed', subject: task.id });
    if (task.acceptedDefinitionRevision !== task.definitionRevision)
      issues.push({ code: 'acceptance-not-current', subject: task.id });
    if (task.currentExecution !== null)
      issues.push({
        code: 'completion-execution-unresolved',
        subject: task.id,
      });
    // A completed cycle member is already invalid; stop recursion at that boundary.
    if (!dependencyCycles.has(task.id)) issues.push(...dependencyIssues(task));
    completedMemo.set(task.id, issues);
    return issues;
  }
  function dependencyIssues(task: Task): Issue[] {
    const issues: Issue[] = [];
    for (const ref of task.dependencies) {
      const dependency = tasks.get(ref.id);
      if (!dependency)
        issues.push({ code: 'dependency-missing', subject: ref.id });
      else if (dependency.definitionRevision !== ref.revision)
        issues.push({ code: 'dependency-revised', subject: ref.id });
      else {
        const causes = completionIssues(dependency);
        if (causes.length > 0)
          issues.push({
            code: 'dependency-not-current',
            subject: ref.id,
            cause: causes[0]!.code,
          });
      }
    }
    return issues;
  }

  const rows: Row[] = [];
  for (const task of tasks.values()) {
    const issues = basics(task);
    if (!dependencyCycles.has(task.id)) issues.push(...dependencyIssues(task));
    if (
      task.currentExecution?.inputDefinitionRevision !== undefined &&
      task.currentExecution.inputDefinitionRevision !== task.definitionRevision
    )
      issues.push({ code: 'execution-definition-revised', subject: task.id });
    let group: Group;
    if (task.currentExecution?.state === 'running') {
      group = 'running';
      if (task.phase !== 'open')
        issues.push({ code: 'running-phase-conflict', subject: task.id });
    } else if (task.currentExecution?.state === 'unknown') {
      group = 'attention';
      issues.push({ code: 'execution-outcome-unknown', subject: task.id });
    } else if (task.phase === 'completed' || task.phase === 'cancelled')
      group = 'history';
    else if (task.phase === 'paused') group = 'paused';
    else group = issues.length > 0 ? 'blocked' : 'ready';
    const completedIssues =
      task.phase === 'completed' ? completionIssues(task) : [];
    issues.push(...completedIssues);
    const distinctIssues = [
      ...new Map(
        issues.map((issue) => [JSON.stringify(issue), issue]),
      ).values(),
    ];
    rows.push({
      id: task.id,
      title: task.title,
      definitionRevision: task.definitionRevision,
      priority: task.priority,
      phase: task.phase,
      group,
      issues: distinctIssues,
      completionCurrent:
        task.phase === 'completed' ? completedIssues.length === 0 : null,
      currentExecution: task.currentExecution
        ? { ...task.currentExecution }
        : null,
      proposals: snapshot.proposals
        .filter((proposal) => proposal.task === task.id)
        .map((proposal) => ({
          id: proposal.id,
          status: proposal.status,
          basisStale:
            proposal.baseDefinitionRevision !== task.definitionRevision,
        })),
    });
  }
  rows.sort(
    (a, b) =>
      groupOrder.indexOf(a.group) - groupOrder.indexOf(b.group) ||
      b.priority - a.priority ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  return {
    snapshotRevision: snapshot.revision,
    policy: 'task-query-experiment-v1',
    rows,
    readyIds: rows.filter((row) => row.group === 'ready').map((row) => row.id),
    proposals: structuredClone(snapshot.proposals),
  };
}
