/**
 * The task process-compose.yaml must start services in this task from its worktrees and
 * everything else from the source's original working directories. Process Compose
 * resolves working_dir against the current directory, so check paths from tasks/<task>/.
 */
import { scratchDir, workDir } from './scratch.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { parse } from 'yaml';
import { loadProcessComposeSource, writeTaskProcessCompose } from '../lib/compose.js';
import { resolveComposeDefaults, resolveProcessComposeSource, validateIntegrations, WORKSPACE_ROOT } from '../lib/paths.js';

const TASK = 'zz-compose-test';
const taskDir = path.join(workDir, TASK);
const outputPath = path.join(taskDir, 'process-compose.yaml');
const reposDir = path.join(scratchDir, 'repos');
const sourceDir = path.join(scratchDir, 'environments', 'example stack');
const sourcePath = path.join(sourceDir, 'process-compose.yaml');
process.env.THE_WORKSPACE_REPOS_DIR = reposDir;
delete process.env.WORK_SPACE_PROCESS_COMPOSE;

const LONG_COMMAND =
  `bash -c 'export NVM_DIR="\${NVM_DIR:-$HOME/.nvm}" && . "$NVM_DIR/nvm.sh" && ` +
  `{ [ -f .nvmrc ] && nvm use; }; npm run build && npm start'`;

const SOURCE = `# Source header: start from the source directory.
version: "0.5"

mcp_server:
  host: localhost
  port: 8098
  expose_control_tools: true

processes:
  features:
    working_dir: ../../repos/example/catalog-api
    command: ${LONG_COMMAND}
    shutdown:
      signal: 2

  cache:
    working_dir: ../../repos/example/cache-api
    command: ${LONG_COMMAND}

  mock-segmentation:
    working_dir: ../../repos/example/monorepo/mocks/mock-catalog
    command: npm start

  # Kept disabled, as in the root file.
  mock-notifications:
    working_dir: ../../repos/example/mock-mail
    command: gunicorn main:app
    is_disabled: true
`;

function run(repoPaths, { dryRun = false } = {}) {
  return writeTaskProcessCompose(loadProcessComposeSource(sourcePath), repoPaths, outputPath, dryRun, { task: TASK });
}

function resolvedDirs() {
  const { processes } = parse(fs.readFileSync(outputPath, 'utf8'));
  return Object.fromEntries(
    Object.entries(processes).map(([name, proc]) => [name, path.resolve(taskDir, proc.working_dir)]),
  );
}

test.beforeEach(() => {
  fs.mkdirSync(sourceDir, { recursive: true });
  fs.writeFileSync(sourcePath, SOURCE, 'utf8');
  fs.rmSync(taskDir, { recursive: true, force: true });
});

test('workspace defaults apply the port hint only to the configured template', () => {
  const defaults = resolveComposeDefaults({ compose: { source: path.relative(WORKSPACE_ROOT, sourcePath), port: 4321 } });
  assert.equal(resolveProcessComposeSource(undefined, defaults), sourcePath);
  const selected = loadProcessComposeSource(undefined, defaults);
  writeTaskProcessCompose(selected, ['example/catalog-api'], outputPath, false, { task: TASK });
  assert.match(fs.readFileSync(outputPath, 'utf8'), /process-compose -p 4321 up/);
  const other = path.join(sourceDir, 'other.yaml');
  fs.writeFileSync(other, SOURCE);
  assert.equal(loadProcessComposeSource(other, defaults).port, undefined);
});

test('rejects malformed local integration options', () => {
  for (const compose of [{ port: 0 }, { port: 65536 }, { port: '1234' }, { source: ' ' }]) {
    assert.throws(() => validateIntegrations({ compose }), /compose\./);
  }
  assert.throws(() => validateIntegrations({ launch: { compounds: 'Group' } }), /launch.compounds/);
  assert.throws(() => validateIntegrations({ launch: { stopAll: 'yes' } }), /launch.stopAll/);
});

test('task repos run from the worktree, the rest from repos/', () => {
  const result = run(['example/catalog-api', 'example/monorepo']);

  assert.deepEqual(result, { total: 4, local: ['features', 'mock-segmentation'], nestWatch: [] });
  const dirs = resolvedDirs();
  assert.equal(dirs.features, path.join(taskDir, 'catalog-api'));
  assert.equal(
    dirs['mock-segmentation'],
    path.join(taskDir, 'monorepo', 'mocks', 'mock-catalog'),
    'a subfolder of a task repo maps into its worktree',
  );
  assert.equal(dirs.cache, path.join(reposDir, 'example/cache-api'));
});

test('commands, comments, is_disabled and mcp_server survive; the source header is replaced', () => {
  run(['example/catalog-api']);
  const content = fs.readFileSync(outputPath, 'utf8');
  const { processes, mcp_server: mcpServer } = parse(content);

  assert.deepEqual(mcpServer, { host: 'localhost', port: 8098, expose_control_tools: true });
  assert.equal(processes.features.command, LONG_COMMAND);
  assert.ok(content.includes(`command: ${LONG_COMMAND}\n`), 'long command stays on one line');
  assert.equal(processes['mock-notifications'].is_disabled, true);
  assert.match(content, /# Kept disabled, as in the root file\./);
  assert.doesNotMatch(content, /Source header/);
  assert.match(content, new RegExp(`cd tasks/${TASK} && process-compose up`));
  assert.ok(content.includes(`--compose-source '${path.relative(WORKSPACE_ROOT, sourcePath)}'`));
  assert.match(content, /Worktree services \(tasks\/zz-compose-test\): features\n/);
});

test('nest start --watch services get --preserveWatchOutput, from the package.json they run', () => {
  const nvm = `bash -c 'export NVM_DIR="\${NVM_DIR:-$HOME/.nvm}" && . "$NVM_DIR/nvm.sh" && nvm use;`;
  fs.writeFileSync(
    sourcePath,
    `version: "0.5"
processes:
  notifications:
    working_dir: ../../repos/example/mail-api
    command: ${nvm} npm run start:dev'
  hub:
    working_dir: ../../repos/example/search-api
    command: ${nvm} npm run start:dev -- --inspect'
  flagged:
    working_dir: ../../repos/example/session-api
    command: ${nvm} npm run start:dev -- --preserveWatchOutput'
  plain:
    working_dir: ../../repos/example/catalog-api
    command: ${nvm} npm run start:dev'
  built:
    working_dir: ../../repos/example/cache-api
    command: ${nvm} npm run build && npm start'
`,
    'utf8',
  );
  const scripts = {
    'mail-api': { 'start:dev': 'nest start --watch' },
    'search-api': {
      'start:dev': 'cross-env NODE_ENV=development nest start --watch',
    },
    'session-api': { 'start:dev': 'nest start --watch' },
    'catalog-api': { 'start:dev': 'nodemon src/index.ts' },
    'cache-api': { build: 'nest build', start: 'node dist/main' },
  };
  for (const [dir, s] of Object.entries(scripts)) {
    fs.mkdirSync(path.join(taskDir, dir), { recursive: true });
    fs.writeFileSync(path.join(taskDir, dir, 'package.json'), JSON.stringify({ scripts: s }));
  }

  const result = run(Object.keys(scripts).map((dir) => `example/${dir}`));
  const content = fs.readFileSync(outputPath, 'utf8');
  const { processes } = parse(content);

  assert.deepEqual(result.nestWatch, ['notifications', 'hub']);
  assert.equal(processes.notifications.command, `${nvm} npm run start:dev -- --preserveWatchOutput'`);
  assert.equal(
    processes.hub.command,
    `${nvm} npm run start:dev -- --preserveWatchOutput --inspect'`,
    'joins arguments already passed after --',
  );
  assert.equal(processes.flagged.command, `${nvm} npm run start:dev -- --preserveWatchOutput'`);
  assert.equal(processes.plain.command, `${nvm} npm run start:dev'`);
  assert.equal(processes.built.command, `${nvm} npm run build && npm start'`);
  assert.match(content, /--preserveWatchOutput added \(nest start --watch\): notifications, hub\n/);
});

test('dry run and a missing source file write nothing', () => {
  run(['example/catalog-api'], { dryRun: true });
  assert.equal(fs.existsSync(outputPath), false);

  fs.rmSync(sourcePath);
  assert.throws(() => run(['example/catalog-api']), /Process Compose source is not a file/);
  assert.equal(fs.existsSync(outputPath), false);
});

test('paths outside repos keep their targets and the workspace Node runner follows a worktree', () => {
  const repo = 'example/catalog-api';
  const runner = path.join(WORKSPACE_ROOT, 'tools/run-with-node.sh');
  const oldRunner = path.relative(path.join(reposDir, repo), runner);
  fs.writeFileSync(sourcePath, `processes:
  features:
    working_dir: ../../repos/${repo}
    command: bash "${oldRunner}" npm start
  helper:
    working_dir: ./helper
    command: ./run.sh
  absolute:
    working_dir: ${scratchDir}
    command: ./run.sh
`);
  run([repo]);
  const { processes } = parse(fs.readFileSync(outputPath, 'utf8'));
  assert.equal(processes.absolute.working_dir, scratchDir);
  assert.equal(path.resolve(taskDir, processes.helper.working_dir), path.join(sourceDir, 'helper'));
  const newRunner = processes.features.command.match(/^bash "([^"]+)"/)[1];
  assert.equal(path.resolve(taskDir, processes.features.working_dir, newRunner), runner);
});

test('the default template path is relative to the workspace root', () => {
  assert.equal(resolveProcessComposeSource(), path.join(WORKSPACE_ROOT, 'environments/process-compose.yaml'));
});

test('CLI compose-source selects the same source on create, add and regenerate', () => {
  const env = { ...process.env, WORK_SPACE_PROCESS_COMPOSE: path.join(scratchDir, 'unused.yaml'), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const exec = (command, args, cwd = scratchDir) => spawnSync(command, args, { cwd, env, encoding: 'utf8' });
  const ok = (...args) => {
    const result = exec(...args);
    assert.equal(result.status, 0, result.stderr || result.stdout);
  };
  const cli = path.join(import.meta.dirname, '../task.mjs');
  const sourceFlag = ['--compose-source', path.relative(scratchDir, sourcePath)];
  const repoPaths = ['example/catalog-api', 'example/cache-api'];
  for (const repo of repoPaths) {
    const dir = path.join(reposDir, repo);
    fs.mkdirSync(dir, { recursive: true });
    ok('git', ['init', '-b', 'main'], dir);
    ok('git', ['-c', 'user.name=Compose test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'Fixture'], dir);
  }
  const runCli = (...args) => ok(process.execPath, [cli, ...args, TASK, ...sourceFlag]);
  runCli('create', '--repo', repoPaths[0], '--from', 'refs/heads/main', '--goal', 'Generate from a custom source.');
  assert.equal(resolvedDirs().features, path.join(taskDir, 'catalog-api'));
  assert.equal(resolvedDirs().cache, path.join(reposDir, repoPaths[1]));
  runCli('add', '--repo', repoPaths[1], '--from', 'refs/heads/main');
  assert.equal(resolvedDirs().cache, path.join(taskDir, 'cache-api'));
  const generated = fs.readFileSync(outputPath, 'utf8');

  const failure = exec(process.execPath, [cli, 'compose', TASK, '--compose-source', 'missing.yaml']);
  assert.notEqual(failure.status, 0);
  assert.match(failure.stderr, /missing\.yaml/);
  assert.equal(fs.readFileSync(outputPath, 'utf8'), generated);
  fs.rmSync(outputPath);
  runCli('compose');
  assert.equal(fs.readFileSync(outputPath, 'utf8'), generated);
});
