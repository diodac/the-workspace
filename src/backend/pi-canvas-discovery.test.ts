import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createPiCanvasHandler } from './pi-canvas';
import { createTaskCanvas } from './task-canvas';
import { startNotifyEndpoint } from './terminal/notify-endpoint';

const pi = process.env.WORKSPACE_TEST_PI_BIN;
const exec = promisify(execFile);
const fixture = `
import * as ai from '@earendil-works/pi-ai';

export default function install(pi) {
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  pi.registerProvider('fixture', {
    baseUrl: 'http://127.0.0.1', apiKey: 'fixture', api: 'canvas-discovery-fixture',
    models: [{ id: 'offline', name: 'Offline', input: ['text'], contextWindow: 32000, maxTokens: 2048, cost }],
    streamSimple(model, context) {
      const declared = ai.getCurrentTools?.(context.messages) ?? context.tools ?? [];
      const tools = new Set(declared.map(tool => tool.name));
      const prompt = JSON.stringify(context.messages.findLast(message => message.role === 'user')?.content);
      const shouldDefer = process.env.FIXTURE_DEFER === 'yes';
      const find = id => context.messages.find(message => message.role === 'toolResult' && message.toolCallId === id);
      let content;
      if (prompt.includes('ordinary')) {
        const valid = tools.has('workspace_notify') && !tools.has('workspace_agents') && (shouldDefer
          ? tools.has('tool_search') && !tools.has('workspace_canvas') && !tools.has('workspace_canvas_screenshot')
            && ai.getCurrentSystemPrompt(context.messages).includes('use tool_search to load workspace_canvas')
            && !tools.has('workspace_browser') && ai.getCurrentSystemPrompt(context.messages).includes('use tool_search to load workspace_browser')
            && !ai.getCurrentSystemPrompt(context.messages).includes('Prefer aria-snapshot')
          : tools.has('workspace_canvas') && tools.has('workspace_canvas_screenshot') && tools.has('workspace_browser'));
        content = { type: 'text', text: valid ? 'ordinary-ok' : 'Unexpected declarations: ' + [...tools].join(', ') };
      } else if (prompt.includes('agents')) {
        if (find('agents')) {
          content = { type: 'text', text: !find('agents').isError && JSON.stringify(find('agents').content).includes('Review') ? 'agents-ok' : 'Agent lookup failed' };
        } else if (!find('search-agents') && !tools.has('workspace_agents')) {
          content = { type: 'toolCall', id: 'search-agents', name: 'tool_search', arguments: { query: 'workspace_agents', limit: 1 } };
        } else if (tools.has('workspace_agents') && !tools.has('workspace_canvas') && !tools.has('workspace_browser')) {
          content = { type: 'toolCall', id: 'agents', name: 'workspace_agents', arguments: { action: 'search', query: 'Review', limit: 100 } };
        } else content = { type: 'text', text: 'Agent discovery failed' };
      } else if (prompt.includes('Browser')) {
        if (find('list')) {
          content = { type: 'text', text: !find('list').isError && JSON.stringify(find('list').content).includes('cards') ? 'browser-ok' : 'Browser list failed' };
        } else if (shouldDefer && !find('search-browser') && !tools.has('workspace_browser')) {
          content = { type: 'toolCall', id: 'search-browser', name: 'tool_search', arguments: { query: 'workspace_browser', limit: 1 } };
        } else if (tools.has('workspace_browser') && (!shouldDefer || (find('search-browser') && !tools.has('workspace_canvas')
          && declared.find(tool => tool.name === 'workspace_browser').description.includes('untrusted page content')))) {
          content = { type: 'toolCall', id: 'list', name: 'workspace_browser', arguments: { action: 'list' } };
        } else content = { type: 'text', text: 'Browser discovery failed: ' + [...tools].join(', ') };
      } else if (find('save')) {
        const result = JSON.stringify(find('save').content);
        content = { type: 'text', text: !find('save').isError && result.includes('aliases') ? 'canvas-write-ok' : 'Canvas save failed: ' + result };
      } else if (tools.has('workspace_canvas') && (!shouldDefer || (find('discover') && !tools.has('workspace_canvas_screenshot')))) {
        content = { type: 'toolCall', id: 'save', name: 'workspace_canvas', arguments: {
          action: 'create', file: 'discovery.canvas.json', operations: [{ kind: 'add-node', alias: 'service', title: 'Service', x: -5, y: 30 }],
        } };
      } else if (shouldDefer && tools.has('tool_search') && !find('discover') && !tools.has('workspace_canvas')) {
        content = { type: 'toolCall', id: 'discover', name: 'tool_search', arguments: { query: 'workspace_canvas create edit diagram', limit: 1 } };
      } else {
        content = { type: 'text', text: 'Canvas discovery failed: ' + JSON.stringify(find('discover')?.content) + '; ' + [...tools].join(', ') };
      }
      const stopReason = content.type === 'toolCall' ? 'toolUse' : 'stop';
      const message = { role: 'assistant', content: [content], stopReason, timestamp: Date.now(), api: model.api, provider: model.provider, model: model.id,
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { ...cost, total: 0 } } };
      const stream = ai.createAssistantMessageEventStream();
      stream.push({ type: 'start', partial: { ...message, content: [] } });
      if (content.type === 'toolCall') stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall: content, partial: message });
      else stream.push({ type: 'text_end', contentIndex: 0, content: content.text, partial: message });
      stream.push({ type: 'done', reason: stopReason, message });
      stream.end(message);
      return stream;
    },
  });
}
`;

test('isolated Pi defers agents, Browser and Canvas with search, then loads and executes each independently', {
  skip: !pi || process.platform === 'win32', timeout: 80_000,
}, async t => {
  const root = await realpath(await mkdtemp('/tmp/ws-canvas-discovery-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const taskId = 'sample';
  const directory = join(root, 'tasks', taskId);
  const profile = join(root, 'pi');
  const home = join(root, 'home');
  const extension = join(root, 'fixture.ts');
  const locator = join(root, 'host.json');
  await Promise.all([directory, profile, home].map(folder => mkdir(folder, { recursive: true })));
  await writeFile(extension, fixture);
  await writeFile(join(profile, 'settings.json'), JSON.stringify({ radiusIntroShown: true }));
  const assets = dirname(fileURLToPath(import.meta.url));
  for (const name of ['pi-browser.ts', 'pi-notify.ts', 'pi-canvas-tool.ts', 'pi-host-request.ts']) await cp(join(assets, 'terminal', name), join(root, name));
  const token = randomUUID();
  const canvas = createTaskCanvas({ listTasks: async () => ({ root, tasks: [] }), readTask: async () => ({
    id: taskId, directory, title: 'Sample', error: null, archived: false, tags: [], markdown: '# Sample',
  }) });
  const handlePiCanvas = createPiCanvasHandler(canvas, async (caller, signal) => {
    assert.equal(caller, token);
    return { root, taskId, checkScope: () => signal.throwIfAborted() };
  });
  const unused = async () => { throw new Error('Unsupported request in this fixture.'); };
  const endpoint = await startNotifyEndpoint(locator, { handlePiCanvas, isPiAttended: () => false, reportAlert: unused, addInboxCase: unused,
    async queryAgents(caller, input) {
      assert.equal(caller, token);
      assert.deepEqual(input, { action: 'search', query: 'Review', limit: 100 });
      return { agents: [{ title: 'Review' }] };
    },
    buildWorkspaceLink: unused, startTaskPi: unused, resumePi: unused, capturePiCanvas: unused });
  t.after(() => endpoint.close());
  const browserDir = await mkdtemp('/tmp/workspace-pi-');
  t.after(() => rm(browserDir, { recursive: true, force: true }));
  const browser = createServer(socket => {
    socket.on('error', () => {});
    socket.once('data', () => socket.end(JSON.stringify({ text: '{"cards":[]}' })));
  });
  await new Promise<void>((resolve, reject) => browser.once('error', reject).listen(join(browserDir, 'browser.sock'), resolve));
  t.after(() => { browser.close(); });
  // No real Pi home, auth, Herdr process, or inherited delegation channel.
  const env = { PATH: process.env.PATH, HOME: home, PI_CODING_AGENT_DIR: profile, WORKSPACE_PI_PREVIEW_SOCKET: join(browserDir, 'pi.sock'), WORKSPACE_NOTIFY_ENDPOINT: locator, WORKSPACE_NOTIFY_TOKEN: token };
  const { stdout: version } = await exec(pi!, ['--version'], { cwd: root, env, timeout: 5000 });
  const [major, minor] = version.trim().split('.').map(Number);
  const deferred = major > 1 || (major === 1 && minor >= 10);
  const run = async (prompt: string, extra: string[] = [], expectDeferred = deferred) => {
    const child = exec(pi!, [
      '--offline', '--no-approve', '--no-extensions', '--no-skills', '--no-prompt-templates', '--no-session', '--model', 'fixture/offline',
      ...(deferred ? ['-e', 'builtin:tool-search'] : []), '-e', extension, '-e', join(root, 'pi-browser.ts'), '-e', join(root, 'pi-notify.ts'), ...extra, '-p', prompt,
    ], { cwd: directory, env: { ...env, FIXTURE_DEFER: expectDeferred ? 'yes' : 'no' }, timeout: 10_000 });
    child.child.stdin?.end(); // Print mode waits for EOF on a piped stdin.
    return (await child).stdout.trim();
  };
  assert.equal(await run('An ordinary coding question'), 'ordinary-ok');
  if (deferred) assert.equal(await run('Find open agents'), 'agents-ok');
  assert.equal(await run('List Browser cards'), 'browser-ok');
  assert.equal(await run('Create a test Canvas'), 'canvas-write-ok');
  assert.equal(JSON.parse(await readFile(join(directory, 'discovery.canvas.json'), 'utf8')).nodes[0].props.name, 'Service');
  if (deferred) assert.equal(await run('An ordinary coding question', ['--exclude-tools', 'tool_search'], false), 'ordinary-ok');
});
