import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { cli } from './workspace-files.mjs';

const exec = promisify(execFile);

test('npx installs the small release archive and initializes a workspace without a checkout', { timeout: 30_000 }, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'workspace-npx-test-'));
  const dist = join(scratch, 'dist');
  const cwd = join(scratch, 'without-checkout');
  const workspace = join(cwd, 'Fresh Workspace');
  const env = { ...process.env, NPM_CONFIG_CACHE: join(scratch, 'npm-cache'), NPM_CONFIG_REGISTRY: 'https://registry.npmjs.org/' };
  for (const key of ['THE_WORKSPACE_TASKS_DIR', 'WORK_SPACE_WORK_DIR', 'THE_WORKSPACE_REPOS_DIR', 'WORK_SPACE_REPOS_DIR']) delete env[key];
  let server;
  try {
    await mkdir(cwd);
    await exec(process.execPath, [join(import.meta.dirname, 'pack-workspace.mjs'), dist], { cwd, env });
    const archives = await readdir(dist);
    assert.equal(archives.length, 1);
    const archive = join(dist, archives[0]);
    const body = await readFile(archive);
    assert.ok(body.length < 128 * 1024, 'The installer should not include the app or its dependencies.');
    const { stdout } = await exec('tar', ['-tzf', archive], { cwd, env });
    const entries = stdout.trim().split('\n');
    assert.ok(entries.includes(`package/${cli}/package-lock.json`));
    assert.ok(entries.includes('package/tools/workspace-template/settings.json'));
    assert.ok(entries.includes('package/tools/pi-extensions/quote-selection.ts'));
    assert.ok(entries.includes('package/.agents/skills/workspace-canvas/canvas.sh'));
    assert.ok(entries.includes('package/.agents/skills/multi-agent-orchestration/templates/assignment.md'));
    assert.ok(entries.every(entry => /^package\/(?:\.agents\/skills\/(?:the-workspace|the-workspace-app|workspace-canvas|multi-agent-orchestration|service-discovery)\/|tools\/|\.nvmrc$|package\.json$|README\.md$)/.test(entry)));
    assert.ok(entries.every(entry => !/(?:^|\/)(?:test|node_modules|\.git|\.the-workspace|\.pi|\.env[^/]*)\//.test(`${entry}/`)));

    server = createServer((request, response) => {
      if (request.url !== `/${basename(archive)}`) { response.writeHead(404).end(); return; }
      response.writeHead(200, { 'Content-Type': 'application/gzip', 'Content-Length': body.length }).end(body);
    });
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${server.address().port}/${basename(archive)}`;
    const installed = await exec('npx', ['--yes', `--package=${url}`, 'create-the-workspace', 'Fresh Workspace'], { cwd, env, timeout: 20_000 });
    assert.match(installed.stdout, /Workspace created at/);
    assert.deepEqual(await readdir(cwd), ['Fresh Workspace']);
    assert.deepEqual(await readdir(join(workspace, 'tasks')), []);
    assert.equal(await readFile(join(workspace, '.the-workspace/settings.json'), 'utf8'),
      await readFile(join(import.meta.dirname, 'workspace-template/settings.json'), 'utf8'));
    const taskCli = join(cli, 'task.mjs');
    await exec(process.execPath, [taskCli, 'create', 'sample-task', '--goal', 'Check the released CLI.'], { cwd: workspace, env });
    const listed = await exec(process.execPath, [taskCli, 'list', '--json'], { cwd: workspace, env });
    assert.deepEqual(JSON.parse(listed.stdout).tasks.map(({ id }) => id), ['sample-task']);

    const pi = join(scratch, 'mock-pi');
    const agent = join(scratch, 'Pi configuration');
    await writeFile(pi, '#!/bin/sh\n[ "$1" = --version ] || exit 1\nprintf "1.6.1\\n"\n', { mode: 0o700 });
    await exec('npx', ['--yes', `--package=${url}`, 'install-workspace-pi', '--quote-only'],
      { cwd: workspace, env: { ...env, WORKSPACE_PI_BIN: pi, PI_CODING_AGENT_DIR: agent }, timeout: 20_000 });
    assert.equal(await readFile(join(agent, 'extensions/quote-selection.ts'), 'utf8'),
      await readFile(join(import.meta.dirname, 'pi-extensions/quote-selection.ts'), 'utf8'));
  } finally {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await rm(scratch, { recursive: true, force: true });
  }
});
