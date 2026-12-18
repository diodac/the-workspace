import fs from 'node:fs';
import path from 'node:path';
import { archiveDirectory, taskLocation } from './task-lifecycle.js';
import { withWorkspaceLock } from './conversation-workspaces.js';
import { initialJournal, journalPath } from './journal.js';
import { renderTaskBriefing, renderTaskIndex } from './briefing.js';
import { validateBriefing, isPlaceholder } from './briefing-validation.js';
import { inspectTaskSpace } from './doctor.js';
import { writeFrontMatter } from './frontmatter.js';
import { childTasksContainer, resolveTaskDir, resolveWorkDir, validateTask, WORKSPACE_ROOT } from './paths.js';
import { resolveTaskGroup } from './task-group.js';
import { orderFields, parseTaskMeta, readTaskMeta } from './task-meta.js';

// These fields would attach task-specific facts or resources if copied as metadata.
const TASK_FIELDS = new Set(['task', 'parent', 'branch', 'based_on', 'pr_base', 'jira', 'repos', 'local_repositories']);
export const GROUPED_TASK_API_VERSION = 1;
export const NAMED_GROUP_TASK_API_VERSION = 1;

function groupMetadata(meta) {
  const group = resolveTaskGroup(meta);
  if (!group) throw new Error('The source task has no resolved group.');
  if (group.levels) {
    const metadata = { group: meta.group.trim() };
    const parts = meta.group.trim().split('/');
    const copiedParts = [];
    for (let i = 0; i < parts.length; i++) {
      const level = group.levels[i];
      if (!level.field) { copiedParts.push(parts[i].trim()); continue; }
      if (level.field === 'jira.epic' || level.field === 'jira.initiative') {
        const key = level.field.slice(5);
        metadata.jira ??= {};
        metadata.jira[key] = level.id;
        if (typeof meta.data.jira[`${key}_title`] === 'string') metadata.jira[`${key}_title`] = meta.data.jira[`${key}_title`];
        copiedParts.push(parts[i].trim());
      } else if (TASK_FIELDS.has(level.field) || level.field.includes('.')) {
        const key = `group_value_${i + 1}`;
        metadata[key] = level.id;
        copiedParts.push(`$${key}`);
      } else {
        metadata[level.field] = meta.data[level.field];
        if (level.field === 'epic' && typeof meta.data.epic_title === 'string') metadata.epic_title = meta.data.epic_title;
        copiedParts.push(parts[i].trim());
      }
    }
    metadata.group = copiedParts.join('/');
    return metadata;
  }
  if (!group.field) return { group: meta.group.trim() };
  if (group.field === 'jira.epic' || group.field === 'jira.initiative') {
    const key = group.field.slice('jira.'.length);
    const jira = { [key]: group.id };
    if (typeof meta.data.jira[`${key}_title`] === 'string') jira[`${key}_title`] = meta.data.jira[`${key}_title`];
    return { group: meta.group.trim(), jira };
  }
  if (TASK_FIELDS.has(group.field) || group.field.includes('.')) {
    return { group: '$group_value', group_value: group.id };
  }
  const fields = { group: meta.group.trim(), [group.field]: meta.data[group.field] };
  if (group.field === 'epic' && typeof meta.data.epic_title === 'string') {
    fields.epic_title = meta.data.epic_title;
  }
  return fields;
}

function assertAvailable(taskDir) {
  try { fs.lstatSync(taskDir); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  throw new Error(`Task path already exists: ${taskDir}. Choose another ID; new never overwrites a task.`);
}

function validateParent(task, parent, options) {
  if (parent == null) return;
  const visited = new Set([task]);
  let cursor = parent;
  while (cursor != null) {
    validateTask(cursor);
    if (visited.has(cursor)) throw new Error(`Invalid parent: cycle through "${cursor}".`);
    visited.add(cursor);
    const meta = readTaskMeta(cursor, options);
    if (meta.source === 'none') throw new Error(`Parent task "${cursor}" has no briefing.`);
    cursor = meta.parent;
  }
}

/** Create a briefing-only task using the existing grouping contract. */
export function createGroupedTask(spec) {
  if (spec.under !== undefined) throw new Error('Grouped creation does not accept under.');
  return createBriefingOnlyTask(spec);
}

export function createChildTask(spec) {
  validateTask(spec.under);
  return createBriefingOnlyTask(spec);
}

function createBriefingOnlyTask(spec) {
  const { task, under, tasksDir = resolveWorkDir() } = spec;
  const workspaceRoot = path.dirname(tasksDir);
  validateTask(task);
  if (under === task) throw new Error('A task cannot be its own parent.');
  if (spec.dryRun) return writeBriefingOnlyTask(spec);
  const write = () => withWorkspaceLock({ directory: path.join(tasksDir, task), workspaceRoot }, () => writeBriefingOnlyTask(spec));
  return under ? withWorkspaceLock(taskLocation(under, { tasksDir, workspaceRoot }), write) : write();
}

function writeBriefingOnlyTask({ task, sameGroupAs, groupName, under, title, goal, parent = null, references = [], dryRun = false,
  tasksDir = resolveWorkDir(), workspaceRoot = WORKSPACE_ROOT, expectedGroup }) {
  validateTask(task);
  if (under) {
    if (under === task) throw new Error('A task cannot be its own parent.');
    if (sameGroupAs != null || groupName != null || parent != null) throw new Error('Use directory nesting without group or parent metadata.');
  } else if ((sameGroupAs == null) === (groupName == null)) {
    throw new Error('Provide a source task or a group name.');
  }
  if (sameGroupAs != null) validateTask(sameGroupAs);
  if (groupName != null && (typeof groupName !== "string" || !groupName.trim() || /[\r\n]/.test(groupName) || groupName.trim().startsWith("$"))) throw new Error("Enter a valid group name.");
  if (typeof title !== 'string' || !title.trim() || /[\r\n]/.test(title)) {
    throw new Error('A non-empty, single-line --title is required.');
  }
  if (typeof goal !== 'string' || isPlaceholder(goal) || /[\r\n]#{1,2}\s|^#{1,2}\s/.test(goal)) {
    throw new Error('A meaningful --goal without section headings is required.');
  }
  if (!Array.isArray(references) || references.some((item) => typeof item !== 'string' || !item.trim() || /[\r\n]/.test(item))) {
    throw new Error('References must be non-empty, single-line strings.');
  }
  const options = { tasksDir };
  assertAvailable(resolveTaskDir(task, tasksDir));
  assertAvailable(path.join(archiveDirectory(tasksDir), task));
  const parentLocation = under ? taskLocation(under, { tasksDir, workspaceRoot }) : null;
  if (parentLocation) {
    if (parentLocation.archived) throw new Error('Restore the parent task before creating children.');
    const instructions = [...parentLocation.ancestors, parentLocation.directory];
    for (const directory of instructions) {
      if (!fs.statSync(path.join(directory, 'AGENTS.md'), { throwIfNoEntry: false })?.isFile()) throw new Error(`Missing AGENTS.md: ${directory}`);
    }
    if (readTaskMeta(under, options).source === 'none') throw new Error(`Parent task "${under}" has no briefing.`);
  }
  const taskDir = path.join(parentLocation ? childTasksContainer(parentLocation.directory) : tasksDir, task);
  const source = sameGroupAs == null ? null : readTaskMeta(sameGroupAs, options);
  if (source && source.source === 'none') throw new Error(`Source task "${sameGroupAs}" has no briefing.`);
  if (source && expectedGroup !== undefined && resolveTaskGroup(source)?.id !== expectedGroup) {
    throw new Error('The group has changed. Refresh the task list and try again.');
  }
  const desiredGroup = source ? resolveTaskGroup(source)?.id : resolveTaskGroup({ group: groupName })?.id;
  const metadata = orderFields({ ...(source ? groupMetadata(source) : groupName == null ? {} : { group: groupName.trim() }), ...(parent == null ? {} : { parent }) });
  validateParent(task, parent, options);

  const indexPath = path.join(taskDir, 'AGENTS.md');
  const briefingPath = path.join(taskDir, `${task}.md`);
  const briefing = writeFrontMatter(renderTaskBriefing(task, {
    title: title.trim(), goal: goal.trim(),
    references: references.length ? references.map((item) => `- ${item.trim()}`).join('\n') : '—',
  }), metadata);
  // Check the rendered document, including YAML round-tripping, before any writes.
  const meta = parseTaskMeta(task, briefing);
  const group = resolveTaskGroup(meta);
  const validation = validateBriefing(briefing, { task });
  if (!validation.ok) throw new Error(validation.findings.filter(({ severity }) => severity === 'fail').map(({ detail }) => detail).join(' '));
  if (group?.id !== desiredGroup) throw new Error('The generated briefing has an invalid group.');
  const result = {
    ok: true, task, taskDir, indexPath, briefingPath, sameGroupAs,
    title: title.trim(), goal: goal.trim(), metadata, resolvedGroup: group, parent: under ?? parent,
    references: references.map((item) => item.trim()), dryRun, created: !dryRun,
  };
  if (dryRun) return result;

  fs.mkdirSync(path.dirname(taskDir), { recursive: true });
  // The workspace lock protects the ID; exclusive mkdir also prevents overwrites.
  fs.mkdirSync(taskDir);
  const written = [];
  try {
    for (const [file, content] of [[indexPath, renderTaskIndex(task, { title: title.trim() })], [briefingPath, briefing], [journalPath(taskDir), initialJournal()]]) {
      // Register ownership before writing so even a partial write can be removed.
      const descriptor = fs.openSync(file, 'wx');
      written.push(file);
      try { fs.writeFileSync(descriptor, content, 'utf8'); }
      finally { fs.closeSync(descriptor); }
    }
    const failures = inspectTaskSpace(task, options).findings.filter((finding) => finding.severity === 'fail');
    if (failures.length) throw new Error(`New task failed doctor: ${failures.map((finding) => finding.detail).join('; ')}`);
    return result;
  } catch (error) {
    // Remove only files owned by this call. Preserve anything added concurrently.
    const retained = [];
    for (const file of written.reverse()) {
      try { fs.unlinkSync(file); }
      catch (cleanupError) { if (cleanupError.code !== 'ENOENT') retained.push(file); }
    }
    try { fs.rmdirSync(taskDir); }
    catch (cleanupError) { if (cleanupError.code !== 'ENOENT') retained.push(taskDir); }
    if (retained.length) error.message += ` Rollback retained: ${retained.join(', ')}.`;
    throw error;
  }
}
