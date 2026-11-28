/**
 * Folder-list changes in the-workspace.code-workspace make VS Code reload the window,
 * which kills a running agent session. These tests pin the CLI contract around that:
 * --defer-vscode never touches the file, the applied path says a reload is coming, and
 * `vscode add|remove` is a faithful round trip.
 *
 * scratch.mjs points the library at a scratch file — the real one belongs to the running
 * VS Code window.
 */
import { codeWorkspacePath as filePath } from './scratch.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  addTaskToWorkspace,
  removeTaskFromWorkspace,
  runVscodeCommand,
  taskInWorkspace,
} from '../lib/workspace.js';

const TASK = 'zz-workspace-entry-test';

const INITIAL = `{
	// keep the comment: the real file has them
	"folders": [
		{
			"path": "."
		}
	],
	"settings": {}
}
`;

function reset() {
  fs.writeFileSync(filePath, INITIAL, 'utf8');
}

function captureLogs(fn) {
  const lines = [];
  const original = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try {
    return { result: fn(), output: lines.join('\n') };
  } finally {
    console.log = original;
  }
}

test.beforeEach(reset);

test('--defer-vscode leaves the file untouched and names the follow-up command', () => {
  const { result, output } = captureLogs(() => addTaskToWorkspace(TASK, false, { defer: true }));

  assert.equal(result, false, 'nothing was added');
  assert.equal(fs.readFileSync(filePath, 'utf8'), INITIAL, 'file byte-identical');
  assert.match(output, new RegExp(`node .agents/skills/the-workspace/scripts/task.mjs vscode add ${TASK}`));
  assert.equal(taskInWorkspace(TASK), false);
});

test('applying the entry announces the VS Code reload', () => {
  const { result, output } = captureLogs(() => addTaskToWorkspace(TASK));

  assert.equal(result, true);
  assert.equal(taskInWorkspace(TASK), true);
  assert.match(output, /reloads this window/);
  assert.match(output, /--defer-vscode/);
});

test('--dry-run reports the entry without writing or promising a reload', () => {
  const { output } = captureLogs(() => addTaskToWorkspace(TASK, true));

  assert.equal(fs.readFileSync(filePath, 'utf8'), INITIAL, 'file byte-identical');
  assert.match(output, /\[dry-run] Add workspace folder/);
  assert.doesNotMatch(output, /reloads this window/);
});

test('vscode add then remove restores the folder list', () => {
  captureLogs(() => runVscodeCommand('add', TASK));
  assert.equal(taskInWorkspace(TASK), true);

  captureLogs(() => runVscodeCommand('remove', TASK));
  assert.equal(taskInWorkspace(TASK), false);
  assert.equal(fs.readFileSync(filePath, 'utf8'), INITIAL, 'round trip is lossless');
});

test('vscode status reports a missing entry with the command that adds it', () => {
  const { result, output } = captureLogs(() => runVscodeCommand('status', TASK));

  assert.equal(result, false);
  assert.match(output, new RegExp(`node .agents/skills/the-workspace/scripts/task.mjs vscode add ${TASK}`));
});

test('deferred removal keeps the entry in place', () => {
  captureLogs(() => addTaskToWorkspace(TASK));
  const withEntry = fs.readFileSync(filePath, 'utf8');

  const { result, output } = captureLogs(() =>
    removeTaskFromWorkspace(TASK, false, { defer: true }),
  );

  assert.equal(result, false);
  assert.equal(fs.readFileSync(filePath, 'utf8'), withEntry, 'file byte-identical');
  assert.match(output, new RegExp(`node .agents/skills/the-workspace/scripts/task.mjs vscode remove ${TASK}`));
});
