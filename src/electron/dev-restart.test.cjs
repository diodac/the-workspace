const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { appendFile, mkdtemp, mkdir, readFile, rm, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { pathToFileURL } = require('node:url');

// The real dev command builds into the checkout. Opt in only from a disposable copy.
const enabled = process.env.WORKSPACE_TEST_DEV_RESTART === '1';
const appDir = path.resolve(__dirname, '../..');

async function until(read, message) {
  const deadline = Date.now() + 20_000;
  do {
    const result = await read();
    if (result) return result;
    await delay(50);
  } while (Date.now() < deadline);
  assert.fail(message);
}

function isRunning(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
}

test('dev restart waits for confirmation and replaces only Electron', {
  skip: !enabled && 'Needs a disposable dev checkout', timeout: 80_000,
}, async t => {
  const scratch = await mkdtemp('/tmp/ws-dev-restart-');
  const profile = path.join(scratch, 'profile');
  const probe = path.join(scratch, 'probe.cjs');
  const trace = path.join(scratch, 'trace.jsonl');
  const restartEndpoint = path.join(profile, 'app-restart.json');
  await mkdir(profile);
  await appendFile(trace, '');
  await writeFile(probe, `
    if (process.versions.electron && process.type === 'browser') setImmediate(() => {
      if (!process.argv.includes('--workspace-hidden-test-window')) throw new Error('Fixture must be hidden');
      const { app, dialog } = require('electron');
      const { appendFileSync } = require('node:fs');
      const emit = data => appendFileSync(${JSON.stringify(trace)}, JSON.stringify({ pid: process.pid, ...data }) + '\\n');
      app.on('browser-window-created', (_event, win) => {
        win.webContents.once('did-finish-load', () => emit({ type: 'window', url: process.env.ELECTRON_RENDERER_URL,
          visible: win.isVisible(), focused: win.isFocused(), active: process.platform === 'darwin' && app.isActive() }));
      });
      app.on('will-quit', () => emit({ type: 'quit' }));
      dialog.showMessageBox = async (_window, options) => {
        if (options?.message !== 'Restart The Workspace?') throw new Error('Unexpected fixture dialog');
        const approved = options.detail.startsWith('approve\\n');
        emit({ type: 'confirmation', approved });
        return { response: approved ? 1 : 0 };
      };
    });
  `);
  // Do not inherit the real Pi/Herdr channels, developer renderer, or debugger flags.
  const env = { PATH: process.env.PATH, HOME: scratch, TMPDIR: scratch, NPM_CONFIG_CACHE: path.join(scratch, 'npm-cache'), NODE_OPTIONS: `--require=${probe}` };
  for (const key of ['DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR', 'SystemRoot']) {
    if (process.env[key]) env[key] = process.env[key]; // graphical transport only
  }
  const dev = spawn('npm', ['run', 'dev', '--', '--', '--workspace-hidden-test-window', `--user-data-dir=${profile}`, '--disable-background-networking'],
    { cwd: appDir, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  const closed = new Promise((resolve, reject) => {
    dev.once('error', reject);
    dev.once('close', (code, signal) => resolve({ code, signal }));
  });
  let output = '';
  for (const stream of [dev.stdout, dev.stderr]) stream.on('data', chunk => { output = (output + chunk).slice(-12_000); });
  const events = async () => (await readFile(trace, 'utf8')).split('\n').slice(0, -1).map(line => JSON.parse(line));
  const endpoint = () => readFile(restartEndpoint, 'utf8').then(JSON.parse).catch(() => undefined);
  const loaded = async id => (await events()).find(event => event.type === 'window' && (id === undefined || event.pid === id));
  t.after(async () => {
    try {
      if (dev.pid) {
        try { process.kill(-dev.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
      }
      await closed.catch(() => {});
    } finally { await rm(scratch, { recursive: true, force: true }); }
  });

  try {
    const first = await until(loaded, 'Dev window did not finish loading');
    assert.deepEqual([first.visible, first.focused, first.active], [false, false, false]);
    const before = await until(endpoint, 'Dev restart endpoint was not registered');
    assert.equal(before.pid, first.pid);
    const extension = pathToFileURL(path.join(profile, 'pi-extensions', 'pi-app-restart.ts'));
    const { installAppRestart } = await import(extension.href);
    let tool;
    let settled;
    installAppRestart({ registerTool(value) { tool = value; }, on(event, handler) {
      assert.equal(event, 'agent_settled');
      settled = handler;
    } }, pathToFileURL(restartEndpoint));
    assert.equal(tool?.name, 'app_restart', 'The installed Pi extension registers the dev restart tool');
    const ctx = { hasUI: true, ui: { notify: message => assert.fail(message) } };
    const request = async reason => {
      await tool.execute(reason, { reason }, undefined, undefined, ctx);
      assert.equal((await events()).some(event => event.type === 'confirmation' && event.approved === (reason === 'approve')), false,
        'Restart is not requested before Pi finishes');
      await settled({ aborted: false }, ctx);
    };
    await request('cancel');
    await until(async () => (await events()).some(event => event.type === 'confirmation' && !event.approved), 'Cancel confirmation did not run');
    assert.equal((await endpoint()).pid, first.pid);
    assert.ok(isRunning(first.pid));

    await request('approve');
    const after = await until(async () => { const candidate = await endpoint(); return candidate && candidate.pid !== first.pid && candidate; },
      'Restart did not publish a new Electron process');
    const second = await until(() => loaded(after.pid), 'Restarted dev window did not finish loading');
    assert.deepEqual([second.visible, second.focused, second.active], [false, false, false]);
    assert.equal(second.url, first.url, 'The same Vite server URL is used after restart');
    assert.equal(output.match(/dev server running for the electron renderer process/g)?.length, 1, 'Vite was not started again');
    assert.equal((await fetch(second.url)).ok, true);
    assert.equal(isRunning(first.pid), false, 'The original Electron process is gone before replacement');
    assert.ok((await events()).some(event => event.type === 'quit' && event.pid === first.pid), 'Normal Electron quit hooks ran');
    assert.equal((await events()).filter(event => event.type === 'window').length, 2);

    dev.kill('SIGTERM');
    await closed;
    await until(() => !isRunning(second.pid), 'Stopping dev should also stop the replacement Electron process');
  } catch (error) {
    t.diagnostic(output);
    throw error;
  }
});
