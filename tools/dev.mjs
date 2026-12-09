import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { constants } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const args = process.argv.slice(2);
const wrapper = 'WORKSPACE_DEV_ELECTRON_WRAPPER';
const executable = 'WORKSPACE_DEV_ELECTRON_PATH';
const entry = 'WORKSPACE_DEV_ELECTRON_ENTRY';
let child;
let stopping;

for (const signal of process.platform === 'win32' ? ['SIGINT', 'SIGTERM'] : ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGUSR2']) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = signal;
    child?.kill(signal);
  });
}

function run(command, argv, env, onMessage) {
  return new Promise((resolve, reject) => {
    const running = spawn(command, argv, { env, stdio: onMessage ? ['inherit', 'inherit', 'inherit', 'ipc'] : 'inherit' });
    child = running;
    if (onMessage) running.on('message', onMessage);
    running.once('error', reject);
    running.once('close', (code, signal) => {
      child = undefined;
      resolve({ code, signal });
    });
  });
}

function exitStatus({ code, signal }) {
  return code ?? (signal && constants.signals[signal] ? 128 + constants.signals[signal] : 1);
}

if (process.env[wrapper] === '1') {
  // Electron Vite supervises this Node process; its Vite server stays alive
  // as we replace only the Electron child after a confirmed, graceful quit.
  const { [executable]: electron, [entry]: appEntry, ...env } = process.env;
  delete env[wrapper];
  if (!electron || !appEntry) throw new Error('Missing Workspace dev Electron launch configuration.');
  env.ELECTRON_EXEC_PATH = electron;
  env.ELECTRON_ENTRY = appEntry;
  env.WORKSPACE_DEV_SUPERVISOR = '1';
  do {
    let restart = false;
    // Matches the private Node IPC message sent by src/electron/app-restart.ts.
    const exit = await run(electron, [appEntry, ...args], env, message => {
      if (message === 'workspace:restart-approved') restart = true;
    });
    if (!restart || exit.code !== 0 || stopping) {
      process.exitCode = exitStatus(exit);
      break;
    }
    console.info('\nrestarting electron app…\n');
  } while (!stopping);
} else {
  const cli = join(dirname(require.resolve('electron-vite/package.json')), 'bin', 'electron-vite.js');
  let appEntry = process.env.ELECTRON_ENTRY || '.';
  const viteArgs = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') { viteArgs.push(...args.slice(i)); break; }
    if (arg === '--entry' || arg.startsWith('--entry=')) {
      const value = arg === '--entry' ? args[++i] : arg.slice('--entry='.length);
      if (!value || value.startsWith('-')) throw new Error('--entry requires a file.');
      appEntry = value;
    } else viteArgs.push(arg);
  }
  const exit = await run(process.execPath, [cli, 'dev', ...viteArgs], {
    ...process.env,
    [wrapper]: '1',
    [executable]: process.env.ELECTRON_EXEC_PATH || require('electron'),
    [entry]: appEntry,
    ELECTRON_EXEC_PATH: process.execPath,
    ELECTRON_ENTRY: fileURLToPath(import.meta.url),
  });
  process.exitCode = exitStatus(exit);
}
