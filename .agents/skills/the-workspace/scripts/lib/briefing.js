import fs from 'node:fs';
import path from 'node:path';
import {
  briefingTitle,
  insertAtSectionEnd,
  taskBriefingPath,
  taskIndexPath,
} from './briefing-markdown.js';
import { parseTaskFrontMatter, serializeFrontMatter } from './frontmatter.js';
import {
  addReposToMeta,
  buildTaskMeta,
  patchTaskMeta,
  readTaskMeta,
} from './task-meta.js';
import {
  assertTaskDirExists,
  discoverActiveTasks,
  repoBasename,
  resolveExistingTaskRepoPaths,
  resolveWorkDir,
  validateTask,
} from './paths.js';

export {
  briefingTitle,
  taskBriefingPath,
  taskIndexPath,
};

/**
 * Resolve task slug from an attachment or explicit path under tasks/.
 * Returns null when the path does not identify a task.
 */
export function resolveTaskFromAttachment(filePath, tasksDir = resolveWorkDir()) {
  if (!filePath || typeof filePath !== 'string') {
    return null;
  }

  const relativePath = path.isAbsolute(filePath) ? path.relative(tasksDir, filePath) : null;
  // The workspace itself may be below a directory also named "tasks".
  const withinTasks = relativePath !== null && !path.isAbsolute(relativePath) && relativePath !== '..' && !relativePath.startsWith(`..${path.sep}`);
  const input = withinTasks ? `tasks/${relativePath}` : filePath;
  const normalized = `/${input.replace(/\\/g, '/').replace(/^\/+/, '')}`;
  const workMarker = normalized.includes('/tasks/') ? '/tasks/' : '/work/';
  const workIdx = normalized.indexOf(workMarker);

  if (workIdx !== -1) {
    const afterWork = normalized.slice(workIdx + workMarker.length);
    const segments = afterWork.split('/').filter(Boolean);
    if (segments.length === 0) {
      return null;
    }
    let index = 0;
    while (segments[index + 1] === 'tasks' && segments[index + 3]) index += 2;
    const task = segments[index];
    const fileName = segments[index + 1];
    if (segments.length === index + 2 && (fileName === 'AGENTS.md' || fileName === `${task}.md`)) return task;
    return null;
  }

  // Attachment chip often shows `<task>/AGENTS.md` or `<task>.md` without work/ prefix
  const baseName = path.basename(normalized);
  const parentName = path.basename(path.dirname(normalized));

  if (baseName === 'AGENTS.md' && parentName && parentName !== '.' && parentName !== '..') {
    return parentName;
  }

  if (baseName.endsWith('.md') && baseName.slice(0, -3) === parentName) {
    return parentName;
  }

  if (baseName.endsWith('.md') && !baseName.includes('/')) {
    const task = baseName.slice(0, -3);
    if (/^[a-z0-9][a-z0-9._-]*$/.test(task)) {
      return task;
    }
  }

  return null;
}

export function renderTaskIndex(task, { title = task } = {}) {
  return `# ${title ?? task}

When working on this task, not one of its nested tasks, read \`${task}.md\` in this directory.
`;
}

export function renderTaskBriefing(task, data = {}) {
  const {
    title = task,
    group,
    basedOn,
    prBase,
    jira,
    epic,
    epicTitle,
    repos = [],
    goal = '—',
    outOfScope = '—',
    acceptanceCriteria = '- [ ] —',
    references = '—',
    sessionLog = `- ${new Date().toISOString().slice(0, 10)} — Workspace created.`,
  } = data;

  const frontMatter = serializeFrontMatter(
    buildTaskMeta({ group, basedOn, prBase, jira, epic, epicTitle, repos }),
  );

  return `${frontMatter}
# ${title}

## Goal

${goal}

## Out of scope

${outOfScope}

## Acceptance criteria

${acceptanceCriteria}

## References

Read these; do not duplicate their content here.

${references}

## Session log

${sessionLog}
`;
}

export function writeTaskIndex(task, options = {}) {
  const filePath = taskIndexPath(task);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, renderTaskIndex(task, options), 'utf8');
  return filePath;
}

export function writeTaskBriefing(task, data = {}) {
  const filePath = taskBriefingPath(task);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, renderTaskBriefing(task, data), 'utf8');
  return filePath;
}

export function initTaskBriefing(task, options = {}) {
  validateTask(task);
  assertTaskDirExists(task);

  let repos = options.repos;
  if (!repos || repos.length === 0) {
    try {
      repos = resolveExistingTaskRepoPaths(task);
    } catch {
      repos = [];
    }
  }

  const indexPath = taskIndexPath(task);
  const existingBriefing = taskBriefingPath(task);
  if (!fs.existsSync(indexPath)) writeTaskIndex(task, { title: options.title ?? (fs.existsSync(existingBriefing) ? briefingTitle(fs.readFileSync(existingBriefing, 'utf8')) : null) ?? task });
  if (fs.existsSync(existingBriefing)) return { indexPath, briefingPath: existingBriefing };
  const briefingPath = writeTaskBriefing(task, {
    title: options.title ?? task,
    group: options.group,
    basedOn: options.basedOn,
    prBase: options.prBase,
    jira: options.jira,
    repos,
    goal: options.goal,
    outOfScope: options.outOfScope,
    acceptanceCriteria: options.acceptanceCriteria,
    references: options.references,
    sessionLog: options.sessionLog,
  });

  return { indexPath, briefingPath };
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

export function appendSessionLogLine(task, line) {
  const briefingPath = taskBriefingPath(task);
  if (!fs.existsSync(briefingPath)) {
    return false;
  }
  const content = fs.readFileSync(briefingPath, 'utf8');
  const entry = line.startsWith('-') ? line : `- ${line}`;
  const { body } = parseTaskFrontMatter(content);
  const prefix = content.slice(0, content.length - body.length);
  fs.writeFileSync(briefingPath, prefix + insertAtSectionEnd(body, 'Session log', entry), 'utf8');
  return true;
}

/** Record worktrees in the briefing's repos list. */
export function appendReposToBriefing(task, repoPaths) {
  const meta = readTaskMeta(task);
  if (meta.source === 'none' || repoPaths.length === 0) return false;
  addReposToMeta(task, repoPaths);
  return readTaskMeta(task).repos.length !== meta.repos.length;
}

/**
 * Scaffold AGENTS.md + <task>.md after create (idempotent if briefing already exists).
 */
export function ensureTaskBriefingOnCreate({
  task,
  title,
  goal,
  fromBranch,
  repoPaths,
  dryRun = false,
}) {
  validateTask(task);
  const briefingPath = taskBriefingPath(task);
  const indexPath = taskIndexPath(task);

  if (dryRun) {
    if (!fs.existsSync(briefingPath)) {
      console.log(`[dry-run] Scaffold task briefing: ${briefingPath}`);
      console.log(`[dry-run] Scaffold task index: ${indexPath}`);
    }
    return;
  }

  if (fs.existsSync(briefingPath)) return;

  const sessionLog = `- ${todayIso()} — Workspace created (\`create\`: ${repoPaths.map((r) => repoBasename(r)).join(', ')})${fromBranch ? `; --from ${fromBranch}` : ''}.`;

  const { briefingPath: written } = initTaskBriefing(task, {
    title,
    goal,
    basedOn: fromBranch,
    repos: repoPaths,
    sessionLog,
  });

  console.log(`Scaffolded task briefing: ${written}`);
}

/**
 * Materialize a briefing-only task folder: the existing briefing is the source of
 * truth, so never re-scaffold over it — only record the worktree that just appeared.
 * Returns warnings the caller must surface (silent drift is what --adopt prevents).
 */
export function mergeTaskBriefingOnAdopt({
  task,
  branch,
  fromBranch,
  repoPaths,
  dryRun = false,
}) {
  validateTask(task);
  const briefingPath = taskBriefingPath(task);
  const warnings = [];

  if (!fs.existsSync(briefingPath)) {
    ensureTaskBriefingOnCreate({ task, branch, fromBranch, repoPaths, dryRun });
    return warnings;
  }

  if (dryRun) {
    console.log(`[dry-run] Keep existing briefing: ${briefingPath}`);
    console.log(
      `[dry-run] Record worktree(s) in briefing: ${repoPaths.map((r) => repoBasename(r)).join(', ')}`,
    );
    console.log('[dry-run] Append session log entry');
    return warnings;
  }

  const meta = readTaskMeta(task);
  const indexPath = taskIndexPath(task);
  if (!fs.existsSync(indexPath)) {
    writeTaskIndex(task, { title: briefingTitle(meta.content) ?? task });
    console.log(`Scaffolded task index: ${indexPath}`);
  }

  const recorded = appendReposToBriefing(task, repoPaths);
  if (!meta.basedOn && fromBranch) {
    patchTaskMeta(task, { based_on: fromBranch });
  }

  appendSessionLogLine(
    task,
    `${todayIso()} — Workspace materialized (\`create --adopt\`: ${repoPaths.map((r) => repoBasename(r)).join(', ')}${fromBranch ? `; --from ${fromBranch}` : ''}).`,
  );

  console.log(
    `Kept existing briefing: ${briefingPath}${recorded ? ' (recorded worktree)' : ''}`,
  );

  return warnings;
}

/**
 * After add: init briefing if missing, else append new repo paths + session log line.
 */
export function ensureTaskBriefingOnAdd({ task, newRepoPaths, dryRun = false }) {
  validateTask(task);
  const briefingPath = taskBriefingPath(task);

  if (dryRun) {
    if (!fs.existsSync(briefingPath)) {
      console.log(`[dry-run] Scaffold task briefing: ${briefingPath}`);
    } else {
      console.log(
        `[dry-run] Update task briefing repos in ${briefingPath}: ${newRepoPaths.join(', ')}`,
      );
    }
    return;
  }

  if (!fs.existsSync(briefingPath)) {
    let repos = newRepoPaths;
    try {
      repos = resolveExistingTaskRepoPaths(task);
    } catch {
      // use newRepoPaths only
    }
    const { briefingPath: written } = initTaskBriefing(task, {
      title: task,
      repos,
      sessionLog: `- ${todayIso()} — Workspace extended (\`add\`: ${newRepoPaths.map((r) => repoBasename(r)).join(', ')}).`,
    });
    console.log(`Scaffolded task briefing: ${written}`);
    return;
  }

  appendReposToBriefing(task, newRepoPaths);
  appendSessionLogLine(
    task,
    `${todayIso()} — \`add\`: ${newRepoPaths.map((r) => repoBasename(r)).join(', ')}`,
  );
}

export function listTaskBriefings() {
  const workDir = resolveWorkDir();
  if (!fs.existsSync(workDir)) {
    return [];
  }

  return discoverActiveTasks(workDir)
    .map(({ id: task, directory }) => {
      const briefingPath = path.join(directory, `${task}.md`);
      if (!fs.existsSync(briefingPath)) {
        return null;
      }
      const title = briefingTitle(fs.readFileSync(briefingPath, 'utf8'));
      return { task, briefingPath, title: title ?? task };
    })
    .filter(Boolean);
}
