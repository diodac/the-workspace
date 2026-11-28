import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { lstat, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { herdrProvider } from './terminal/herdr-provider';
import { currentPiConversation } from './terminal/pi-channel';
import { createTerminalSessions } from './terminal/sessions';

const hc = process.env.WORKSPACE_TEST_HC_BIN;
const pi = process.env.WORKSPACE_TEST_PI_BIN;
const exec = promisify(execFile);

async function waitFor<T>(check: () => T | Promise<T>, message: string): Promise<NonNullable<T>> {
  const until = Date.now() + 10_000;
  while (Date.now() < until) {
    const result = await check();
    if (result) return result;
    await delay(30);
  }
  assert.fail(message);
}

test('a real idle Pi exits through its shutdown hook in Herdr and resumes the same conversation', { timeout: 35_000, skip: !hc || !pi }, async () => {
  const scratch = await realpath(await mkdtemp('/tmp/ws-pi-sleep-real-'));
  const root = join(scratch, 'workspace');
  const task = { id: 'task', title: 'Task', tags: [], archived: false, error: null };
  const cwd = join(root, 'tasks', task.id);
  const context = { kind: 'task', id: task.id } as const;
  const target = { kind: 'terminal', program: 'pi', key: '144e1f0c-9efe-4fd9-8a66-380aca9da5dc' } as const;
  const wrapper = join(scratch, 'pi-fixture');
  const piHome = join(scratch, 'pi');
  const profile = join(scratch, 'app');
  const history = join(scratch, 'history.jsonl');
  const timestamp = new Date().toISOString();
  const conversationId = 'real-pi-sleep-conversation';
  const environment: Record<string, string | undefined> = {
    HC_SESSION: basename(scratch), HC_SOCKET: undefined, HC_TERMINAL_ID: undefined,
    XDG_RUNTIME_DIR: join(scratch, 'run'), WORKSPACE_HC_BIN: hc, WORKSPACE_PI_BIN: wrapper,
    ...Object.fromEntries(['CONFIG', 'DATA', 'STATE', 'CACHE'].map(key => [`XDG_${key}_HOME`, join(scratch, key.toLowerCase())])),
  };
  const previous = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
  const replaceEnv = (values: typeof environment) => {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  const sessions = createTerminalSessions(herdrProvider, {
    listTasks: async root => ({ root, tasks: [{ ...task, directory: cwd }] }),
    readTask: async () => ({ ...task, directory: cwd, markdown: '' }),
  }, profile, { directory: fileURLToPath(new URL('./terminal/', import.meta.url)), extensions: [
    { file: 'pi-response-preview.ts', feature: 'preview' }, { file: 'pi-delegation.ts', feature: 'delegation' },
  ] }, () => {}, () => {}, () => {}, undefined, undefined, undefined, { profile, idleMs: 25, sweepMs: 25 });
  let started = false;
  try {
    replaceEnv(environment);
    await Promise.all([mkdir(cwd, { recursive: true }), mkdir(piHome), mkdir(environment.XDG_RUNTIME_DIR!, { mode: 0o700 })]);
    await writeFile(history, [
      { type: 'session', version: 3, id: conversationId, timestamp, cwd },
      { type: 'message', id: '12345678', parentId: null, timestamp, message: { role: 'user', content: 'Original history for the sleep test', timestamp: Date.parse(timestamp) } },
    ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
    await writeFile(wrapper, `#!/bin/sh\nexport PI_CODING_AGENT_DIR=${quote(piHome)}\nfor arg do\n  if [ "$arg" = --session ]; then have_session=1; fi\ndone\nif [ "$have_session" != 1 ]; then set -- --session ${quote(history)} "$@"; fi\nexec ${quote(pi!)} --offline --no-approve --no-extensions --no-skills --no-themes --no-prompt-templates "$@"\n`, { mode: 0o700 });
    const core = await exec(hc!, ['server', 'start', '--json'], { timeout: 8000 });
    started = true;
    assert.equal(JSON.parse(core.stdout).live, 0, 'Only an isolated test core may be used');
    sessions.startObserving(root);
    const attach = () => sessions.attach(root, context, target, { cols: 100, rows: 30 }, { foreground: '#ffffff', background: '#000000', cursor: '#ffffff' });
    const first = await attach();
    const firstAddress = sessions.livePiReference(root, first)?.address;
    const originalChannel = sessions.piChannelForAttachment(first);
    await waitFor(() => currentPiConversation(originalChannel).catch(() => undefined), 'Pi did not open its private channel');
    sessions.detach(first);
    await waitFor(() => sessions.getActivity(root).some(entry => entry.activity.state === 'sleeping'), 'The real Pi terminal did not exit');
    assert.deepEqual(sessions.getAgentProcesses(root), []);
    await assert.rejects(lstat(originalChannel), { code: 'ENOENT' }, 'Normal Pi shutdown must clean up the preview socket');
    const resumed = await attach();
    assert.notEqual(sessions.livePiReference(root, resumed)?.address, firstAddress);
    assert.equal(await waitFor(() => currentPiConversation(sessions.piChannelForAttachment(resumed)).catch(() => undefined), 'Pi did not reopen its private channel'), conversationId);
  } finally {
    sessions.detachAll();
    sessions.stopObserving();
    try { if (started) await exec(hc!, ['server', 'stop', '--json'], { timeout: 8000 }); }
    finally { replaceEnv(previous); await rm(scratch, { recursive: true, force: true }); }
  }
});
