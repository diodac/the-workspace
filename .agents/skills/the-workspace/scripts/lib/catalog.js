import fs from 'node:fs/promises';
import { archiveDirectory, readArchiveManifest } from './task-lifecycle.js';
import syncFs from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { normalizeTaskTags } from './task-tags.js';
import path from 'node:path';
import { briefingTitle } from './briefing-markdown.js';
import { writeFrontMatter, parseFrontMatter, parseTaskFrontMatter } from './frontmatter.js';
import { discoverActiveTasks, findActiveTask, resolveWorkDir, validateTask } from './paths.js';
import { parseTaskMeta } from './task-meta.js';
import { resolveTaskGroup } from './task-group.js';
import { resolveTaskRelations } from './task-relations.js';
import { readRepositoryStates } from './repository-state.js';

export { validateBriefing } from './briefing-validation.js';

const MAX_BRIEFING_BYTES = 2 * 1024 * 1024;

function text(value, field) {
  if (value == null || value === '' || value === '—') return null;
  if (typeof value !== 'string') throw new Error(`Invalid ${field}: expected a string.`);
  return value.trim() || null;
}

function stringList(value, field) {
  if (value == null) return [];
  const values = Array.isArray(value) ? value : [value];
  return values.map((item) => text(item, field)).filter(Boolean);
}

function isInside(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

async function locations(workDir, task, allowArchived = false, activeEntries) {
  validateTask(task);
  const root = await fs.realpath(workDir);
  const entry = findActiveTask(task, root, activeEntries);
  const active = entry?.directory ?? path.join(root, task);
  const archiveRoot = archiveDirectory(root);
  const archive = path.join(archiveRoot, task);
  let directory;
  let archived = false;
  try { directory = await fs.realpath(active); }
  catch (error) {
    if (!allowArchived || error.code !== 'ENOENT') throw error;
    directory = await fs.realpath(archive);
    archived = true;
  }
  if (!isInside(archived ? archiveRoot : root, directory) || (archived && directory !== archive)) throw new Error('Workspace is outside the work directory.');
  if (allowArchived && !archived && syncFs.lstatSync(archive, { throwIfNoEntry: false })) throw new Error('Task exists in both active tasks and archive.');
  return { root, directory, ancestors: entry?.ancestors ?? [], briefingPath: path.join(directory, `${task}.md`), archived };
}

async function readBriefing(directory, briefingPath) {
  const realPath = await fs.realpath(briefingPath);
  if (!isInside(directory, realPath)) throw new Error('Briefing is outside its workspace.');
  const stat = await fs.stat(realPath);
  if (!stat.isFile()) throw new Error('Briefing is not a regular file.');
  if (stat.size > MAX_BRIEFING_BYTES) throw new Error('Briefing exceeds the 2 MiB limit.');
  return fs.readFile(realPath, 'utf8');
}

function summary(task, directory, briefingPath, content) {
  const meta = parseTaskMeta(task, content);
  const resolvedGroup = resolveTaskGroup(meta);
  return {
    id: task,
    title: briefingTitle(meta.body) ?? task,
    path: directory,
    briefingPath,
    group: meta.group?.trim() || null,
    parent: meta.parent,
    tags: normalizeTaskTags(meta.data.tags),
    resolvedGroup,
    jira: text(meta.jira, 'jira'),
    epic: text(meta.epic, 'epic'),
    epicTitle: text(meta.epicTitle, 'epic_title'),
    initiative: text(meta.initiative, 'jira.initiative'),
    repos: stringList(meta.repos, 'repos'),
    localRepos: stringList(meta.data.local_repositories, 'local_repositories'),
    error: null,
  };
}

/** Read a single workspace. IDs are validated and symlinks cannot escape work/. */
async function readWorkspaceRecord(task, { workDir, activeEntries, includeRepositories = true }) {
  const { root, directory, ancestors, briefingPath, archived } = await locations(workDir, task, true, activeEntries);
  const archive = archived ? readArchiveManifest(directory, task) : null;
  const content = await readBriefing(directory, briefingPath);
  const item = summary(task, directory, briefingPath, content);
  const physicalParent = archive?.parent ?? (ancestors.length ? path.basename(ancestors.at(-1)) : null);
  if (physicalParent && item.parent != null) throw new Error('A nested task cannot declare parent metadata; its directory defines the parent.');
  const parentLocation = archive?.parent ? findActiveTask(archive.parent, root, activeEntries) : null;
  return {
    ...item,
    parent: physicalParent ?? item.parent,
    archived, archivedAt: archive?.archivedAt ?? null, archiveRepositories: archive?.repositories ?? [],
    originalPath: !archived ? directory : archive?.parent ? parentLocation && path.join(parentLocation.directory, 'tasks', task) : path.join(root, task),
    repositories: includeRepositories && !archived ? await readRepositoryStates(directory) : [],
    content, markdown: parseFrontMatter(content).body,
  };
}

function unreadableRecord(id, root, error, activeEntries = []) {
  const entry = activeEntries.find((item) => item.id === id);
  const archived = !entry && !syncFs.existsSync(path.join(root, id)) && syncFs.existsSync(path.join(archiveDirectory(root), id));
  const directory = entry?.directory ?? path.join(archived ? archiveDirectory(root) : root, id);
  return {
    archived, archivedAt: null, archiveRepositories: [],
    id, title: id, path: directory, briefingPath: path.join(directory, `${id}.md`),
    group: null, resolvedGroup: null, parent: null, tags: [], jira: null, epic: null,
    epicTitle: null, initiative: null, repos: [], localRepos: [], repositories: [],
    error: error.code === 'ENOENT' ? 'Workspace briefing is missing.' : error.message,
  };
}

async function catalogEntries(root, includeArchived) {
  const activeEntries = discoverActiveTasks(root);
  const paths = new Map();
  const push = (id, directory) => paths.set(id, [...(paths.get(id) ?? []), directory]);
  for (const { id, directory } of activeEntries) push(id, directory);
  if (includeArchived) {
    const archiveRoot = archiveDirectory(root);
    try {
      for (const entry of await fs.readdir(archiveRoot, { withFileTypes: true })) {
        if (entry.isDirectory() && /^[a-z0-9][a-z0-9._-]*$/.test(entry.name) && !entry.name.includes('..')) {
          push(entry.name, path.join(archiveRoot, entry.name));
        }
      }
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return { activeEntries, paths };
}

/** Keep broken or briefing-only workspaces visible without breaking the whole list. */
async function loadWorkspaces(workDir, includeRepositories, includeArchived = false) {
  const root = await fs.realpath(workDir);
  const { activeEntries, paths } = await catalogEntries(root, includeArchived);
  const workspaces = await Promise.all([...paths.keys()].map(async (name) => {
    try {
      const detail = await readWorkspaceRecord(name, { workDir: root, activeEntries, includeRepositories });
      const { content, markdown, ...item } = detail;
      return item;
    } catch (error) {
      return unreadableRecord(name, root, error, activeEntries);
    }
  }));
  workspaces.sort((a, b) => a.id.localeCompare(b.id));
  return { workDir: root, workspaces };
}

export async function listWorkspaces({ workDir = resolveWorkDir(), includeArchived = false } = {}) {
  const result = await loadWorkspaces(workDir, true, includeArchived);
  return { ...result, workspaces: resolveTaskRelations(result.workspaces) };
}

export async function readWorkspace(task, { workDir = resolveWorkDir(), includeRepositories = true } = {}) {
  const detail = await readWorkspaceRecord(task, { workDir, includeRepositories });
  const { workspaces } = await loadWorkspaces(workDir, false, true);
  const records = workspaces.filter((record) => record.id !== task);
  records.push(detail);
  const resolved = resolveTaskRelations(records).find((record) => record.id === task);
  return { ...detail, parent: resolved.parent, relations: resolved.relations };
}

/** Canonical task API; legacy workspace names remain readable for older consumers. */
export async function listTasks({ tasksDir = resolveWorkDir(), includeArchived = false } = {}) {
  const { workDir, workspaces } = await listWorkspaces({ workDir: tasksDir, includeArchived });
  return { tasksDir: workDir, tasks: workspaces };
}
export function readTask(task, { tasksDir = resolveWorkDir(), includeRepositories = true, includeRelations = true } = {}) {
  if (!includeRelations) return readWorkspaceRecord(task, { workDir: tasksDir, includeRepositories });
  return readWorkspace(task, { workDir: tasksDir, includeRepositories });
}

/** Apply incremental edits to the latest file so stale clients cannot replace other tags. */
async function writeTaskTags(task, { add = [], remove = [] } = {}, { tasksDir = resolveWorkDir() } = {}) {
  const added = normalizeTaskTags(add);
  const removed = new Set(normalizeTaskTags(remove));
  const { directory, briefingPath } = await locations(tasksDir, task);
  // Keep the read/modify/rename synchronous to serialize mutations in this process.
  const target = syncFs.realpathSync(briefingPath);
  if (!isInside(directory, target)) throw new Error('Briefing is outside its workspace.');
  const stat = syncFs.statSync(target);
  if (!stat.isFile()) throw new Error('Briefing is not a regular file.');
  if (stat.size > MAX_BRIEFING_BYTES) throw new Error('Briefing exceeds the 2 MiB limit.');
  const content = syncFs.readFileSync(target, 'utf8');
  const { data } = parseTaskFrontMatter(content);
  const tags = normalizeTaskTags([...normalizeTaskTags(data.tags).filter((tag) => !removed.has(tag)), ...added]);
  const next = writeFrontMatter(content, { tags });
  if (Buffer.byteLength(next) > MAX_BRIEFING_BYTES) throw new Error('Briefing exceeds the 2 MiB limit.');
  if (next !== content) {
    const temporary = path.join(path.dirname(target), `.tags-${randomUUID()}.tmp`);
    try {
      syncFs.writeFileSync(temporary, next, { flag: 'wx', mode: stat.mode & 0o777 });
      syncFs.renameSync(temporary, target);
    } finally { syncFs.rmSync(temporary, { force: true }); }
  }
}

export async function updateTaskTags(task, edits, options = {}) {
  await writeTaskTags(task, edits, options);
  return readTask(task, options);
}

/** A per-connection metadata cache. Call invalidate on filesystem events or explicit refresh. */
export function createTaskCatalog({ tasksDir = resolveWorkDir(), includeArchived = false } = {}) {
  let records = new Map();
  let entries;
  let all = true;
  let rescan = true;
  const dirty = new Set();
  let pending;
  let revision = 0;

  function invalidate(change) {
    if (!change || change.all) { all = true; rescan = true; }
    else {
      rescan ||= Boolean(change.rescan);
      for (const id of change.taskIds ?? []) dirty.add(id);
    }
  }

  async function flush() {
    while (all || rescan || dirty.size) {
      const rereadAll = all;
      const scan = rescan;
      const changed = new Set(dirty);
      all = false; rescan = false; dirty.clear();
      try {
        const next = new Map(records);
        const root = await fs.realpath(tasksDir);
        if (scan) {
          const nextEntries = await catalogEntries(root, includeArchived);
          for (const id of next.keys()) if (!nextEntries.paths.has(id)) next.delete(id);
          for (const [id, paths] of nextEntries.paths) {
            if (!next.has(id) || JSON.stringify(paths) !== JSON.stringify(entries?.paths.get(id))) {
              next.set(id, null);
              changed.add(id);
            }
          }
          entries = nextEntries;
        }
        if (rereadAll) for (const id of next.keys()) changed.add(id);
        await Promise.all([...changed].filter((id) => next.has(id)).map(async (id) => {
          let record;
          try { record = await readWorkspaceRecord(id, { workDir: root, activeEntries: entries.activeEntries, includeRepositories: false }); }
          catch (error) { record = unreadableRecord(id, root, error, entries.activeEntries); }
          const previous = records.get(id);
          const { content, markdown, ...metadata } = record;
          const digest = content === undefined ? null : createHash('sha256').update(content).digest('hex');
          const same = previous && previous.digest === digest && previous.error === record.error && previous.archived === record.archived && previous.path === record.path;
          next.set(id, { ...metadata, digest, briefingVersion: same ? previous.briefingVersion : ++revision });
        }));
        records = next;
      } catch (error) { invalidate(); throw error; }
    }
  }

  async function ready() {
    // Share in-flight work; invalidations during an await are drained by flush's loop.
    pending ??= flush().finally(() => { pending = null; });
    await pending;
  }

  function resolvedRecords() {
    return resolveTaskRelations([...records.values()].sort((a, b) => a.id.localeCompare(b.id)));
  }

  async function readCachedTask(id) {
    validateTask(id);
    await ready();
    const record = resolvedRecords().find((task) => task.id === id);
    if (!record) throw new Error('Task is missing from tasks/.');
    if (record.error) throw new Error(record.error);
    const detail = await readWorkspaceRecord(id, { workDir: tasksDir, includeRepositories: false });
    return { ...detail, parent: record.parent, relations: record.relations, briefingVersion: record.briefingVersion };
  }

  return {
    invalidate,
    async listTasks() {
      await ready();
      return { tasksDir, tasks: resolvedRecords().map(({ digest, ...record }) => record) };
    },
    readTask: readCachedTask,
    async updateTaskTags(id, edits) {
      await writeTaskTags(id, edits, { tasksDir });
      invalidate({ taskIds: [id] });
      return readCachedTask(id);
    },
    async readWorkingCopies(id) {
      const { directory, archived } = await locations(tasksDir, id, true);
      return archived ? [] : readRepositoryStates(directory);
    },
  };
}
