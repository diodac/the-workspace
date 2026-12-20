import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const script = join(import.meta.dirname, 'init-workspace.mjs');
const cli = '.agents/skills/the-workspace/scripts/task.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'workspace-init-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function init(cwd, destination, env = process.env) {
  return spawnSync(process.execPath, [script, destination], { cwd, env, encoding: 'utf8' });
}

function runTask(cwd, ...args) {
  const env = { ...process.env };
  for (const key of ['THE_WORKSPACE_TASKS_DIR', 'WORK_SPACE_WORK_DIR', 'THE_WORKSPACE_REPOS_DIR', 'WORK_SPACE_REPOS_DIR']) delete env[key];
  const result = spawnSync('bash', ['tools/run-with-node.sh', 'bash', '-c', 'exec node "$@" >&3', 'bash', cli, ...args], {
    cwd, env, encoding: 'utf8', stdio: ['ignore', 'ignore', 'pipe', 'pipe'],
  });
  assert.equal(result.status, 0, result.stderr);
  return result.output[3];
}

// Reserve a real empty directory as a folder picker would.
test('initializes an empty workspace outside the app and runs the CLI from it', t => {
  const root = fixture(t);
  const workspace = join(root, 'My Workspace');
  mkdirSync(workspace);
  const result = init(root, 'My Workspace');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Workspace created at/);
  assert.deepEqual(readdirSync(workspace).sort(), ['.agents', '.gitignore', '.nvmrc', '.the-workspace', 'AGENTS.md', 'README.md', 'repos', 'tasks', 'the-workspace.code-workspace', 'tools']);
  assert.equal(readFileSync(join(workspace, '.the-workspace/settings.json'), 'utf8'),
    readFileSync(join(import.meta.dirname, 'workspace-template/settings.json'), 'utf8'));
  assert.deepEqual(readdirSync(join(workspace, '.agents/skills')).sort(), ['multi-agent-orchestration', 'service-discovery', 'the-workspace', 'the-workspace-app', 'workspace-canvas']);
  assert.deepEqual(readdirSync(join(workspace, 'repos')), []);
  assert.deepEqual(JSON.parse(runTask(workspace, 'list', '--all', '--json')).tasks, []);

  runTask(workspace, 'create', 'first-task', '--title', 'First task', '--goal', 'Verify a fresh workspace.');
  runTask(workspace, 'tags', 'first-task', '--add-tag', 'status:Open', '--json');
  const item = JSON.parse(runTask(workspace, 'show', 'first-task', '--json'));
  assert.equal(item.title, 'First task');
  assert.deepEqual(item.tags, ['status:Open']);
  assert.match(item.markdown, /Verify a fresh workspace/);
  runTask(workspace, 'doctor', 'first-task', '--briefing-only');
  assert.notEqual(init(root, workspace).status, 0);
  assert.ok(existsSync(join(workspace, 'tasks/first-task/first-task.md')));
});

test('refuses non-empty destinations, symlinks and destinations inside the app checkout', t => {
  const root = fixture(t);
  const workspace = join(root, 'existing');
  const alias = join(root, 'alias');
  mkdirSync(workspace);
  writeFileSync(join(workspace, '.keep'), 'existing data');
  symlinkSync(workspace, alias);
  for (const dest of [workspace, alias]) {
    const result = init(root, dest);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /new or empty directory/);
  }
  const inside = init(root, join(import.meta.dirname, 'no-workspace-here'));
  assert.notEqual(inside.status, 0);
  assert.match(inside.stderr, /outside the application checkout/);
  assert.deepEqual(readdirSync(root).sort(), ['alias', 'existing']);
  assert.equal(readFileSync(join(workspace, '.keep'), 'utf8'), 'existing data');
});

test('leaves no partial workspace when dependency installation fails', t => {
  const root = fixture(t);
  const workspace = join(root, 'not-yet-created');
  const result = init(root, workspace, { ...process.env, NVM_DIR: join(root, 'missing-nvm') });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Could not install task CLI dependencies/);
  assert.deepEqual(readdirSync(root), []);
});
