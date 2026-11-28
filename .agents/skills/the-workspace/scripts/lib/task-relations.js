/** A parent is another task in the same workspace, identified by directory name. */
export function parentId(value) {
  if (value == null || (typeof value === 'string' && !value.trim())) return null;
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/.test(value.trim()) || value.includes('..')) {
    throw new Error('Invalid parent: expected one task ID (directory name), not a Jira URL or path.');
  }
  return value.trim();
}

/** Resolve direct relationships once per catalog, without inheriting groups or state. */
export function resolveTaskRelations(tasks) {
  const records = tasks.map((task) => ({ ...task, parent: null, relations: { parent: null, children: [], issues: [] } }));
  const byId = new Map(records.map((task) => [task.id, task]));
  const reference = (task) => ({ id: task.id, title: task.title, available: !task.error });
  const issue = (task, severity, detail) => task.relations.issues.push({ severity, detail });

  for (let index = 0; index < tasks.length; index++) {
    const task = records[index];
    try { task.parent = parentId(tasks[index].parent); }
    catch (error) { issue(task, 'fail', error.message); continue; }
    if (!task.parent) continue;
    if (task.parent === task.id) {
      issue(task, 'fail', 'A task cannot be its own parent.');
      continue;
    }
    const parent = byId.get(task.parent);
    task.relations.parent = parent ? reference(parent) : { id: task.parent, title: task.parent, available: false };
    if (!parent) {
      issue(task, 'warn', `Parent task "${task.parent}" is missing from tasks/.`);
    } else {
      parent.relations.children.push(reference(task));
      if (parent.error) issue(task, 'warn', `Parent task "${task.parent}" has an unreadable briefing.`);
    }
  }

  // Every node is visited once, including chains that lead into a cycle.
  const visited = new Set();
  for (const task of records) {
    const chain = [];
    const positions = new Map();
    let cursor = task.id;
    while (byId.has(cursor) && !visited.has(cursor)) {
      if (positions.has(cursor)) {
        const cycle = chain.slice(positions.get(cursor));
        if (cycle.length > 1) {
          const detail = `Cycle in parent relations: ${[...cycle, cursor].join(' -> ')}.`;
          for (const id of cycle) issue(byId.get(id), 'fail', detail);
        }
        break;
      }
      positions.set(cursor, chain.length);
      chain.push(cursor);
      cursor = byId.get(cursor).parent;
    }
    for (const id of chain) visited.add(id);
  }

  for (const task of records) {
    task.relations.children.sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  }
  return records;
}
