import type { RecentPiConversation, SessionActivity, TaskSummary } from '../../shared/desktop-api';
import { screenTabKey, type ScreenTabColor, type ScreenTabColors } from '../../shared/screen-tabs';

export function resumableTasks(tasks: ReadonlyMap<string, TaskSummary>, taskId: string, rows: readonly RecentPiConversation[]) {
  const latest = new Map<string, RecentPiConversation>();
  for (const row of rows) {
    const previous = latest.get(row.taskId);
    if (!previous || previous.updatedAt < row.updatedAt) latest.set(row.taskId, row);
  }
  const children = new Map<string, string[]>();
  for (const task of tasks.values()) {
    if (!task.parent) continue;
    const siblings = children.get(task.parent) ?? [];
    siblings.push(task.id);
    children.set(task.parent, siblings);
  }
  const result: { task: TaskSummary; session: RecentPiConversation; depth: number }[] = [];
  const seen = new Set<string>();
  function visit(id: string, depth: number) {
    const task = tasks.get(id);
    if (!task || task.archived || task.error || seen.has(id)) return;
    seen.add(id);
    const session = latest.get(id);
    if (session) result.push({ task, session, depth });
    for (const child of children.get(id) ?? []) visit(child, depth + 1);
  }
  visit(taskId, 0);
  return result;
}

export type TaskNode = {
  task: TaskSummary; children: TaskNode[]; agents?: readonly SessionActivity[]; color?: ScreenTabColor;
  matched: boolean; waiting: boolean; completed: boolean; attention: boolean; pinned: boolean; branchPinned: boolean; latest: number; working: number; descendants: number;
};

export const groupFilters = ['All', 'Working', 'Waiting', 'Pinned'] as const;
export type GroupFilter = typeof groupFilters[number];

export function childTitle(parent: string, title: string) {
  const prefix = parent.split(/\s+[–—-]\s+/, 1)[0];
  if (!prefix || !title.startsWith(prefix)) return title;
  return title.slice(prefix.length).match(/^\s+[–—-]\s+(.+)$/)?.[1] ?? title;
}

export function taskTree(tasks: readonly TaskSummary[], terms: string[], pinned: ReadonlySet<string>,
  times: ReadonlyMap<string, number>, activity: ReadonlyMap<string, readonly SessionActivity[]>, colors: ScreenTabColors, showCompleted = false, filter: GroupFilter = 'All') {
  const nodes = new Map<string, TaskNode>();
  const matches: TaskSummary[] = [];
  for (const task of tasks) {
    const key = screenTabKey({ kind: 'task', id: task.id });
    const agents = activity.get(key);
    const pin = pinned.has(task.id);
    const completed = task.tags.some(tag => /^status:(done|completed|closed|cancelled|canceled)$/i.test(tag));
    const attention = !!agents?.some(({ activity }) => activity.question || ['working', 'blocked', 'error'].includes(activity.state));
    const waiting = !!agents?.some(({ activity }) => activity.question || activity.state === 'blocked');
    nodes.set(task.id, { task, children: [], agents, color: colors[key], matched: false, waiting, completed, attention, pinned: pin, branchPinned: pin,
      latest: times.get(task.id) ?? 0, descendants: 0, working: Number(agents?.some(a => a.activity.state === 'working') ?? false) });
  }
  const roots: TaskNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.task.parent && nodes.get(node.task.parent);
    // Never hide a malformed cycle or an active task with an archived parent.
    const seen = new Set([node.task.id]);
    let ancestor = parent;
    while (ancestor && !seen.has(ancestor.task.id)) {
      seen.add(ancestor.task.id);
      ancestor = ancestor.task.parent && nodes.get(ancestor.task.parent);
    }
    (parent && !ancestor ? parent.children : roots).push(node);
  }
  function visible(branch: TaskNode[], nested = false): TaskNode[] {
    return branch.filter(node => {
      const { task } = node;
      const text = [task.title, task.id, ...task.tags, ...task.jiraLinks?.map(link => link.label) ?? []].join(' ').toLowerCase();
      node.children = visible(node.children, true);
      if (!showCompleted && node.completed && !node.attention && !node.pinned && !node.children.length) return false;
      node.matched = terms.every(term => text.includes(term));
      for (const child of node.children) {
        node.latest = Math.max(node.latest, child.latest);
        node.branchPinned ||= child.branchPinned;
        node.attention ||= child.attention;
        node.waiting ||= child.waiting;
        node.working += child.working;
        node.descendants += 1 + child.descendants;
      }
      return node.matched || node.children.length > 0;
    }).sort((a, b) => Number(b.branchPinned) - Number(a.branchPinned)
      || (nested ? Number(b.attention) - Number(a.attention) : 0) || b.latest - a.latest);
  }
  const all = visible(roots);
  const groups = { All: all, Working: all.filter(n => n.working), Waiting: all.filter(n => n.waiting), Pinned: all.filter(n => n.branchPinned) };
  const branches: string[] = [];
  function collect(node: TaskNode) {
    if (node.matched) matches.push(node.task);
    if (node.children.length) branches.push(node.task.id);
    node.children.forEach(collect);
  }
  groups[filter].forEach(collect);
  return { roots: groups[filter], matches, groups, branches };
}
