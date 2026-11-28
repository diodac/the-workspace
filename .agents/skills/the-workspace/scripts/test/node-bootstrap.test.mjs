import os from 'node:os';
const fixtures = [];
process.on('exit', () => { for (const root of fixtures) fs.rmSync(root, { recursive: true, force: true }); });
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const runner = fileURLToPath(new URL('../../../../../tools/run-with-node.sh', import.meta.url));

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'the-workspace-node-bootstrap-'));
  fixtures.push(root);
  const cwd = path.join(root, 'repo', 'nested');
  const nvmDir = path.join(root, 'nvm');
  const marker = path.join(root, 'application-started');
  fs.mkdirSync(cwd, { recursive: true });
  fs.mkdirSync(nvmDir);
  return { root, cwd, nvmDir, marker };
}

function start({ cwd, nvmDir, marker }) {
  return spawnSync('bash', [runner, 'bash', '-c', 'printf started > "$1"', 'application', marker], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, NVM_DIR: nvmDir, BASH_ENV: '', ENV: '' },
  });
}

test('a pin in a parent directory blocks application startup when nvm is missing', () => {
  const f = fixture();
  fs.writeFileSync(path.join(f.root, 'repo', '.nvmrc'), '22\n');
  const result = start(f);
  assert.equal(result.status, 1);
  assert.equal(fs.existsSync(f.marker), false);
});

test('an nvm initialization failure propagates without starting the application', () => {
  const f = fixture();
  fs.writeFileSync(path.join(f.cwd, '.nvmrc'), '22\n');
  fs.writeFileSync(path.join(f.nvmDir, 'nvm.sh'), 'return 23\n');
  const result = start(f);
  assert.equal(result.status, 23);
  assert.equal(fs.existsSync(f.marker), false);
});

test('an unavailable pinned Node version blocks application startup', () => {
  const f = fixture();
  fs.writeFileSync(path.join(f.cwd, '.nvmrc'), 'unavailable\n');
  fs.writeFileSync(path.join(f.nvmDir, 'nvm.sh'), 'nvm() { return 17; }\n');
  const result = start(f);
  assert.equal(result.status, 17);
  assert.equal(fs.existsSync(f.marker), false);
});

test('a directory without a Node pin can start without nvm', () => {
  const f = fixture();
  const result = start(f);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(f.marker, 'utf8'), 'started');
});
