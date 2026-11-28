import fs from 'node:fs';
import { parse, stringify } from 'comment-json';
import {
  resolveCodeWorkspaceFile,
  taskWorkspaceFolderEntry,
} from './paths.js';

/**
 * Rewriting the folder list makes VS Code reload the window, which kills the tool
 * connection of an agent session running inside it. Both notices below exist so the
 * caller learns this from the CLI instead of from prose in a skill.
 */
function reloadNotice(entryPath) {
  return (
    `VS Code reloads this window because the folder list changed (${entryPath}).\n` +
    'An agent session running here loses its tools until it is restarted; ' +
    'pass --defer-vscode to postpone the folder-list change.'
  );
}

function deferNotice(command) {
  return (
    'Deferred: the folder list in the-workspace.code-workspace was NOT touched, so no reload.\n' +
    `Apply it when a reload is acceptable: node .agents/skills/the-workspace/scripts/task.mjs ${command}`
  );
}

function readWorkspace(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  return parse(raw);
}

function writeWorkspace(filePath, workspace) {
  fs.writeFileSync(filePath, `${stringify(workspace, null, '\t')}\n`, 'utf8');
}

function folderPaths(workspace) {
  return (workspace.folders ?? []).map((folder) => folder.path);
}

export function taskInWorkspace(task) {
  const filePath = resolveCodeWorkspaceFile();
  if (!fs.existsSync(filePath)) return false;
  const workspace = readWorkspace(filePath);
  return folderPaths(workspace).includes(taskWorkspaceFolderEntry(task).path);
}

export function addTaskToWorkspace(task, dryRun = false, { defer = false } = {}) {
  const filePath = resolveCodeWorkspaceFile();
  const workspace = readWorkspace(filePath);
  const entry = taskWorkspaceFolderEntry(task);
  const paths = folderPaths(workspace);

  if (paths.includes(entry.path)) {
    console.log(`Workspace entry already exists: ${entry.path}`);
    return false;
  }

  if (defer) {
    console.log(deferNotice(`vscode add ${task}`));
    return false;
  }

  workspace.folders = [...(workspace.folders ?? []), entry];
  console.log(dryRun ? `[dry-run] Add workspace folder: ${entry.path}` : `Add workspace folder: ${entry.path}`);

  if (!dryRun) {
    writeWorkspace(filePath, workspace);
    console.log(reloadNotice(entry.path));
  }

  return true;
}

export function removeTaskFromWorkspace(task, dryRun = false, { defer = false, filePath = resolveCodeWorkspaceFile(), quiet = false } = {}) {
  const log = (...args) => { if (!quiet) console.log(...args); };
  if (!fs.existsSync(filePath)) return false;
  if (defer) { log(deferNotice(`vscode remove ${task}`)); return false; }
  const workspace = readWorkspace(filePath);
  const entryPath = taskWorkspaceFolderEntry(task).path;
  const before = workspace.folders ?? [];
  const after = before.filter((folder) => folder.path !== entryPath);

  if (after.length === before.length) {
    log(`Workspace entry not found: ${entryPath}`);
    return false;
  }

  workspace.folders = after;
  log(dryRun ? `[dry-run] Remove workspace folder: ${entryPath}` : `Remove workspace folder: ${entryPath}`);

  if (!dryRun) {
    writeWorkspace(filePath, workspace);
    log(reloadNotice(entryPath));
  }

  return true;
}

/** `node .agents/skills/the-workspace/scripts/task.mjs vscode <add|remove|status> <task>` — folder-list change on its own. */
export function runVscodeCommand(action, task, { dryRun = false } = {}) {
  if (action === 'status') {
    const present = taskInWorkspace(task);
    console.log(
      present
        ? `Workspace entry present: ${taskWorkspaceFolderEntry(task).path}`
        : `Workspace entry missing: ${taskWorkspaceFolderEntry(task).path} (apply: node .agents/skills/the-workspace/scripts/task.mjs vscode add ${task})`,
    );
    return present;
  }

  if (action === 'add') {
    return addTaskToWorkspace(task, dryRun);
  }

  return removeTaskFromWorkspace(task, dryRun);
}
