const assert = require('node:assert/strict');
const apiId = '01a23c3b-348c-7b46-9400-e2397f738716';
const webId = '01a23c3b-348c-7996-9611-9fe7ab5b8b0a';

const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { createConnection } = require('node:net');
const { cp, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { test } = require('node:test');
const { setTimeout: sleep } = require('node:timers/promises');
const { promisify, isDeepStrictEqual } = require('node:util');
const electron = require('electron');
const { _electron } = require('playwright');

const exec = promisify(execFile);
const checkout = path.resolve(__dirname, '../..');
const appDir = process.env.WORKSPACE_TEST_APP_DIR || checkout;
const hcBinary = process.env.WORKSPACE_TEST_HC_BIN;
const nodeWrapper = path.join(checkout, 'tools/run-with-node.sh');
const proto = path.join(checkout, 'prototypes/canvas');
const quote = value => `'${value.replaceAll("'", "'\\''")}'`;

async function drag(page, node, dx, dy, duringDrag) {
  await node.hover();
  const box = await node.boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  const zoom = await node.evaluate(element => new DOMMatrix(getComputedStyle(element.closest('.react-flow__viewport')).transform).a);
  await page.mouse.move(x, y);
  await page.mouse.down();
  try {
    await page.mouse.move(x + dx * zoom, y + dy * zoom, { steps: 8 });
    await duringDrag?.();
  } finally { await page.mouse.up(); }
}

const position = node => node.evaluate(element => {
  const transform = new DOMMatrix(element.style.transform);
  return { x: Math.round(transform.e), y: Math.round(transform.f) };
});

async function waitForLayout(file, expected) {
  const deadline = Date.now() + 5000;
  let layout;
  do {
    layout = JSON.parse(await readFile(file, 'utf8')).layout;
    if (isDeepStrictEqual(layout, expected)) return;
    await sleep(20);
  } while (Date.now() < deadline);
  assert.deepEqual(layout, expected);
}

async function openWorkspace(desktop, root) {
  await desktop.evaluate(async ({ BrowserWindow, dialog, Menu }, root) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    const deadline = Date.now() + 5000;
    do {
      const item = Menu.getApplicationMenu()?.getMenuItemById('open-workspace');
      if (item?.enabled) { item.click({}, BrowserWindow.getAllWindows()[0], {}); return; }
      await new Promise(resolve => setTimeout(resolve, 50));
    } while (Date.now() < deadline);
    throw new Error('Open Workspace menu did not become enabled');
  }, root);
}

function requestHost(endpoint, token, fields) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(endpoint);
    socket.setEncoding('utf8');
    let body = '';
    socket.once('connect', () => socket.write(`${JSON.stringify({ token, ...fields })}\n`));
    socket.on('data', chunk => body += chunk);
    socket.once('error', reject);
    socket.setTimeout(20_000, () => socket.destroy(new Error('Workspace host timed out')));
    socket.once('end', () => {
      try { resolve(JSON.parse(body)); } catch (error) { reject(error); }
    });
  });
}

test('canvas and Pi terminal edit the same task file in isolated Electron', { timeout: 45_000, skip: !hcBinary || process.platform === 'win32' }, async t => {
  // Keep the isolated Herdr socket below macOS's UNIX socket path limit.
  const scratch = await realpath(await mkdtemp('/tmp/ws-canvas-'));
  const root = path.join(scratch, 'workspace');
  const cwd = path.join(root, 'tasks/sample');
  const name = 'architecture.canvas.json';
  const file = path.join(cwd, name);
  const scripts = path.join(root, '.agents/skills/the-workspace/scripts');
  const pi = path.join(scratch, 'pi-fixture');
  const env = { ...process.env, HC_SESSION: path.basename(scratch), XDG_RUNTIME_DIR: path.join(scratch, 'run'),
    WORKSPACE_HC_BIN: hcBinary, WORKSPACE_PI_BIN: pi };
  for (const key of Object.keys(env)) {
    if ((key.startsWith('HC_') && key !== 'HC_SESSION') || key.startsWith('WORKSPACE_DELEGATION_')
      || ['WORKSPACE_PI_PREVIEW_SOCKET', 'ELECTRON_RENDERER_URL'].includes(key)) delete env[key];
  }
  for (const key of ['CONFIG', 'DATA', 'STATE', 'CACHE']) env[`XDG_${key}_HOME`] = path.join(scratch, key.toLowerCase());
  const hc = async (...args) => JSON.parse((await exec(hcBinary, args, { env, timeout: 8000 })).stdout);
  let desktop;
  let coreStarted = false;
  t.after(async () => {
    try { await desktop?.close(); }
    finally {
      try { if (coreStarted) await hc('server', 'stop', '--json'); }
      finally { await rm(scratch, { recursive: true, force: true }); }
    }
  });
  await Promise.all([scripts, cwd, path.join(root, 'tools'), path.join(root, '.the-workspace')].map(dir => mkdir(dir, { recursive: true })));
  await mkdir(env.XDG_RUNTIME_DIR, { mode: 0o700 });
  await cp(nodeWrapper, path.join(root, 'tools/run-with-node.sh'));
  await cp(path.join(checkout, '.nvmrc'), path.join(root, '.nvmrc'));
  const task = { id: 'sample', title: 'Canvas sample', path: cwd, tags: [], archived: false, error: null, markdown: '# Canvas sample' };
  await writeFile(path.join(scripts, 'task.mjs'), `const task = ${JSON.stringify(task)};\nconsole.log(JSON.stringify(process.argv[2] === 'list' ? { tasks: [task] } : task));\n`);
  await writeFile(pi, `#!/bin/bash
    task_dir="$PWD"
    printf 'Canvas fixture ready\\n'
    while IFS= read -r line; do
      if [[ "$line" == 'apply' ]]; then
        (cd ${quote(checkout)} && \
          bash ${quote(nodeWrapper)} node ${quote(path.join(proto, 'canvas.mjs'))} read "$task_dir" ${quote(name)} && \
          bash ${quote(nodeWrapper)} node ${quote(path.join(proto, 'canvas.mjs'))} add "$task_dir" ${quote(name)} "$(< ${quote(path.join(proto, 'add-db.json'))})") \
          && printf 'Canvas agent saved\\n'
      fi
    done
  `, { mode: 0o700 });
  const core = await hc('server', 'start', '--json');
  coreStarted = true;
  assert.equal(core.live, 0, 'Use an isolated core, never a user terminal');

  desktop = await _electron.launch({ executablePath: electron, args: [appDir,
    `--user-data-dir=${path.join(scratch, 'profile')}`, '--workspace-hidden-test-window'], env });
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on('pageerror', failure => errors.push(failure.message));
  const window = await desktop.browserWindow(page);
  await window.evaluate(view => view.setContentSize(1450, 800));
  await openWorkspace(desktop, root);
  await page.getByRole('button', { name: /^Canvas sample/ }).click();
  const zones = page.getByRole('region', { name: 'Zone', exact: true });
  const piZone = zones.first();
  await piZone.locator('.xterm-rows').getByText('Canvas fixture ready', { exact: true }).waitFor();
  await piZone.getByRole('button', { name: 'Split side by side' }).click();
  await zones.nth(1).getByRole('button', { name: 'Canvas', exact: true }).click();
  const canvas = zones.nth(1).getByRole('region', { name: 'Canvas' });
  const picker = canvas.getByRole('combobox', { name: 'Canvas document' });
  await canvas.getByRole('button', { name: 'New canvas' }).click();
  const createPopup = page.getByRole('dialog', { name: 'New canvas' });
  await createPopup.getByRole('textbox', { name: 'Canvas name' }).fill('architecture');
  await createPopup.getByRole('checkbox', { name: 'Start with example' }).check();
  await createPopup.getByRole('button', { name: 'Create canvas', exact: true }).click();
  await createPopup.waitFor({ state: 'hidden' });
  const api = canvas.getByTestId(`rf__node-${apiId}`);
  await api.waitFor();
  const descriptionIcon = api.getByRole('button', { name: 'Show description' });
  assert.equal(await descriptionIcon.count(), 0, 'Cards without a description have no comment icon');
  assert.equal(await canvas.getByRole('button', { name: 'Save canvas' }).count(), 0);
  const original = await readFile(file);
  await drag(page, api, 45, -90, async () => {
    assert.deepEqual(await readFile(file), original, 'No frame is saved while the pointer is held');
  });
  await canvas.getByText('Autosaved.', { exact: true }).waitFor();
  const moved = JSON.parse(await readFile(file, 'utf8'));
  assert.ok(moved.layout[apiId].x > 370 && moved.layout[apiId].y < 210);
  assert.deepEqual(await position(api), moved.layout[apiId]);
  const viewport = canvas.locator('.react-flow__viewport');
  const transform = () => viewport.evaluate(el => el.style.transform);
  const zoomIn = await transform();
  await canvas.getByRole('button', { name: 'Zoom Out', exact: false }).click();
  await page.waitForFunction(value => document.querySelector('.canvas-flow .react-flow__viewport').style.transform !== value, zoomIn);
  const zoomed = await transform();
  const pane = await canvas.locator('.react-flow__pane').boundingBox();
  await page.mouse.move(pane.x + 20, pane.y + 20);
  await page.mouse.down();
  await page.mouse.move(pane.x + 55, pane.y + 50, { steps: 5 });
  await page.mouse.up();
  const view = await transform();
  assert.notEqual(view, zoomed, 'Pan the diagram before moving API');

  const { address } = (await hc('ls', '--json')).terminals[0];
  const token = (await hc('get', address, '--json')).labels['workspace-app-notify-token'];
  assert.ok(token, 'The fixture Pi has a task-scoped Workspace host token');
  const endpoint = JSON.parse(await readFile(path.join(scratch, 'profile', 'workspace-notify.json'), 'utf8'));
  assert.match((await requestHost(endpoint, randomUUID(), { canvasScreenshot: name })).error, /not a live Pi terminal/);
  assert.match((await requestHost(endpoint, token, { canvasScreenshot: '../architecture.canvas.json' })).error, /lowercase letters/);
  await desktop.evaluate(({ app }) => {
    globalThis.canvasCaptures = [];
    globalThis.captureFailures = [];
    globalThis.captureWindowShown = false;
    app.on('browser-window-created', function captureProbe(_, win) {
      const contents = win.webContents;
      win.on('show', () => { globalThis.captureWindowShown = true; });
      contents.on('console-message', ({ level, message }) => { if (level === 'error') globalThis.captureFailures.push(message); });
      contents.on('did-fail-load', (_event, code, message) => globalThis.captureFailures.push(`${code}: ${message}`));
      const execute = contents.executeJavaScript.bind(contents);
      contents.executeJavaScript = async (...args) => {
        try { return await execute(...args); }
        catch (error) { globalThis.captureFailures.push(error.message); throw error; }
      };
      const capture = contents.capturePage.bind(contents);
      contents.capturePage = async (...args) => {
        const summary = await contents.executeJavaScript(`(() => {
          const nodes = [...document.querySelectorAll('.react-flow__node')];
          const captions = [...document.querySelectorAll('[data-canvas-caption]')];
          const paths = [...document.querySelectorAll('.react-flow__edge-path')];
          const fits = [...nodes, ...captions, ...paths].every(el => {
            const box = el.getBoundingClientRect();
            return box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
          });
          return { nodes: nodes.length, captions: captions.length, edges: paths.length, fits, hasWriter: !!window.workspace };
        })()`);
        globalThis.canvasCaptures.push({ ...summary, visible: win.isVisible(), cropped: !!args[0] });
        return capture(...args);
      };
    });
  });
  const wideName = 'artefacts/Wide layout/architecture.canvas.json';
  const wideFile = path.join(cwd, wideName);
  await mkdir(path.dirname(wideFile), { recursive: true });
  const wideGraph = structuredClone(moved);
  wideGraph.layout[apiId] = { x: 100_000, y: 80_000 };
  wideGraph.layout[webId] = { x: -100_000, y: -80_000 };
  wideGraph.nodes.find(node => node.id === webId).style = { fill: 'amber' };
  const wideBytes = JSON.stringify(wideGraph);
  await writeFile(wideFile, wideBytes);
  async function capturePng(canvasScreenshot) {
    const reply = await requestHost(endpoint, token, { canvasScreenshot });
    assert.equal(reply.ok, true, reply.ok ? undefined : `${reply.error} ${JSON.stringify(await desktop.evaluate(() => globalThis.captureFailures))}`);
    const png = Buffer.from(reply.image, 'base64');
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    return { image: reply.image, width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
  }
  const all = await capturePng(name);
  const wide = await capturePng({ file: wideName });
  assert.ok(all.width > 500 && all.height > 500);
  assert.deepEqual([wide.width, wide.height], [all.width, all.height]);
  const at = wideGraph.layout[webId];
  const region = { x: at.x - 32, y: at.y - 32, width: 172 + 64, height: 68 + 64 };
  assert.match((await requestHost(endpoint, token, { canvasScreenshot: { file: wideName, nodeIds: [webId], region } })).error, /either region or nodeIds/);
  assert.match((await requestHost(endpoint, token, { canvasScreenshot: { file: wideName, nodeIds: ['01a23c3b-348c-7996-9611-9fe7ab5b8b0c'] } })).error, /does not exist/);
  const explicit = await capturePng({ file: wideName, region });
  const byCard = await capturePng({ file: wideName, nodeIds: [webId] });
  assert.ok(explicit.width < wide.width && explicit.height < wide.height, 'Fragment returns a cropped PNG, not a full viewport');
  assert.deepEqual([explicit.width, explicit.height], [byCard.width, byCard.height]);
  for (const { image } of [explicit, byCard]) {
    const amberPixels = await desktop.evaluate(({ nativeImage }, data) => {
      const bitmap = nativeImage.createFromBuffer(Buffer.from(data, 'base64')).toBitmap();
      let count = 0;
      for (let i = 0; i < bitmap.length; i += 4) {
        const [blue, green, red] = [bitmap[i], bitmap[i + 1], bitmap[i + 2]];
        if (red > blue + 20 && red > green + 2) count++;
      }
      return count;
    }, image);
    assert.ok(amberPixels > 2000, 'The distant card is actually visible and enlarged in the cropped PNG');
  }
  assert.deepEqual(await desktop.evaluate(({ BrowserWindow }) => ({ captures: globalThis.canvasCaptures, shown: globalThis.captureWindowShown, windows: BrowserWindow.getAllWindows().length })), {
    captures: [false, false, true, true].map(cropped => ({ nodes: 2, captions: 1, edges: 1, fits: !cropped, hasWriter: false, visible: false, cropped })), shown: false, windows: 1,
  });
  const hostCanvas = (action, fields = {}, caller = token) => requestHost(endpoint, caller, { canvas: { action, ...fields } });
  assert.match((await hostCanvas('list', {}, randomUUID())).error, /not a live Pi terminal/);
  assert.deepEqual((await hostCanvas('list')).canvas.files, [name, wideName]);
  const inspectionName = 'artefacts/diagnostics/layout-check.canvas.json';
  const inspectionFile = path.join(cwd, inspectionName);
  const rejected = await hostCanvas('create', { file: inspectionName, operations: [{ kind: 'add-edge', alias: 'bad', from: '$a', to: '$b' }] });
  assert.match(rejected.error, /Unknown node reference/);
  await assert.rejects(readFile(inspectionFile), { code: 'ENOENT' });
  const created = await hostCanvas('create', { file: inspectionName, operations: [
    { kind: 'add-node', alias: 'a', title: 'Card title with a lot of text that will be clipped', labels: ['Very long card label for inspection'],
      x: 0, y: 0, width: 96, height: 48, description: 'diagnostic '.repeat(3500) },
    { kind: 'add-node', alias: 'b', title: 'B', x: 12, y: 0 },
    { kind: 'add-node', alias: 'c', title: 'C', x: 420, y: 100 },
    { kind: 'add-edge', alias: 'hidden', label: 'Overlapping endpoints', from: '$a', to: '$b' },
    { kind: 'add-edge', alias: 'caption', label: 'Visible caption', from: '$b', to: '$c' },
  ] });
  assert.equal(created.ok, true, created.error);
  const { aliases, revision } = created.canvas;
  const snapshot = await hostCanvas('read', { file: inspectionName });
  assert.equal(snapshot.canvas.revision, revision);
  assert.deepEqual(snapshot.canvas.nodes.find(n => n.id === aliases.a), {
    id: aliases.a, title: 'Card title with a lot of text that will be clipped', x: 0, y: 0, width: 96, height: 48,
  });
  const full = await hostCanvas('read', { file: inspectionName, revision, view: 'full', nodeIds: [aliases.a] });
  assert.equal(full.canvas.diagram.nodes[0].props.description.length, 'diagnostic '.length * 3500);
  const inspectionBytes = await readFile(inspectionFile);
  const checked = await hostCanvas('check', { file: inspectionName, revision });
  assert.equal(checked.ok, true, checked.error);
  assert.equal(checked.canvas.revision, revision);
  assert.ok(checked.canvas.problems.some(p => p.kind === 'overlapping-cards' && p.nodeIds.includes(aliases.a) && p.nodeIds.includes(aliases.b)));
  assert.ok(checked.canvas.problems.some(p => p.kind === 'clipped-title' && p.nodeId === aliases.a));
  assert.ok(checked.canvas.problems.some(p => p.kind === 'clipped-labels' && p.nodeId === aliases.a));
  assert.equal(checked.canvas.truncated, false);
  assert.deepEqual(await readFile(inspectionFile), inspectionBytes);
  await capturePng(inspectionName);
  assert.equal(await desktop.evaluate(({ BrowserWindow }) => globalThis.captureWindowShown || BrowserWindow.getAllWindows().length !== 1), false);
  assert.equal(await transform(), view, 'Saving and inspecting a Canvas must not change the live viewport');
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), moved);
  assert.equal(await readFile(wideFile, 'utf8'), wideBytes);
  const pending = canvas.getByText('Canvas changed on disk.', { exact: true });
  let afterCli, draft;
  await drag(page, api, 0, 70, async () => {
    draft = await position(api);
    assert.ok(draft.y > moved.layout[apiId].y);
    await piZone.locator('[data-terminal-input]').focus();
    await page.keyboard.type('apply');
    await page.keyboard.press('Enter');
    await piZone.locator('.xterm-rows').getByText('Canvas agent saved', { exact: true }).waitFor();
    afterCli = JSON.parse(await readFile(file, 'utf8'));
    assert.deepEqual(afterCli.layout[apiId], moved.layout[apiId], 'Pi saw the last completed move');
    await pending.waitFor();
    assert.equal(await canvas.getByTestId(`rf__node-${afterCli.edges.find(e => e.id === 'api-to-db').to}`).count(), 0, 'Do not replace an active drag');
    assert.deepEqual(await position(api), draft);
  });
  await canvas.getByText('Autosaved and merged disk changes.', { exact: true }).waitFor();
  await pending.waitFor({ state: 'hidden' });
  assert.deepEqual(await position(api), draft);
  assert.equal(await transform(), view, 'Merged save must preserve pan and zoom');
  const actual = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(actual, { ...afterCli, layout: { ...afterCli.layout, [apiId]: draft } });
  const dbId = afterCli.edges.find(e => e.id === 'api-to-db').to;
  const db = canvas.getByTestId(`rf__node-${afterCli.edges.find(e => e.id === 'api-to-db').to}`);
  assert.deepEqual(await position(db), afterCli.layout[dbId], 'Merged save must not lay out the new node again');
  const edge = canvas.getByTestId('rf__edge-api-to-db');
  const arrowPath = edge.locator('path[marker-end]');
  await arrowPath.waitFor({ state: 'attached' });
  const caption = canvas.locator('[data-canvas-caption="api-to-db"]');
  await caption.getByText('READS_WRITES', { exact: true }).waitFor();
  const description = caption.getByText('Czyta i zapisuje dane', { exact: true });
  await description.waitFor();
  await canvas.getByRole('combobox', { name: 'Connection style' }).hover();
  const captionContrast = await caption.evaluate(label => {
    const card = label.closest('.canvas-flow').querySelector('.react-flow__node');
    const theme = document.documentElement.dataset;
    const originalTheme = theme.theme;
    const pixel = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    function luminance(cssColor) {
      pixel.fillStyle = cssColor;
      pixel.fillRect(0, 0, 1, 1);
      const [r, g, b] = Array.from(pixel.getImageData(0, 0, 1, 1).data).slice(0, 3).map(byte => {
        const value = byte / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }
    try {
      return ['light', 'dark'].map(mode => {
        theme.theme = mode;
        const labelStyle = getComputedStyle(label), cardStyle = getComputedStyle(card);
        const shades = [luminance(labelStyle.backgroundColor), luminance(labelStyle.color)];
        return { mode, contrast: (Math.max(...shades) + 0.05) / (Math.min(...shades) + 0.05),
          distinct: labelStyle.backgroundColor !== cardStyle.backgroundColor && labelStyle.color !== cardStyle.color
            && parseFloat(labelStyle.borderTopLeftRadius) > parseFloat(cardStyle.borderTopLeftRadius) };
      });
    } finally { theme.theme = originalTheme; }
  });
  for (const { mode, contrast, distinct } of captionContrast) {
    assert.ok(distinct, `Default edge captions must look different from cards in ${mode} mode`);
    assert.ok(contrast >= 4.5, `Edge caption text contrast in ${mode} mode is ${contrast.toFixed(2)}:1`);
  }
  const style = canvas.getByRole('combobox', { name: 'Connection style' });
  const direction = canvas.getByRole('combobox', { name: 'Auto-layout direction' });
  const straight = await arrowPath.getAttribute('d');
  const bytesBeforeToggle = await readFile(file);
  assert.equal(await style.inputValue(), 'straight');
  assert.equal(await direction.inputValue(), 'LR');
  await style.selectOption('orthogonal');
  assert.notEqual(await arrowPath.getAttribute('d'), straight, 'A diagonal connection uses a different path in Orthogonal');
  assert.equal(await description.isVisible(), true);
  await style.selectOption('straight');
  assert.equal(await arrowPath.getAttribute('d'), straight);
  assert.equal(await direction.inputValue(), 'LR');
  assert.equal(await transform(), view, 'Toggling the connection style preserves pan and zoom');
  for (const [id, saved] of Object.entries(actual.layout)) {
    assert.deepEqual(await position(canvas.getByTestId(`rf__node-${id}`)), saved);
  }
  assert.deepEqual(await readFile(file), bytesBeforeToggle, 'The connection style is not saved to the diagram');
  const operation = JSON.parse(await readFile(path.join(proto, 'add-db.json'), 'utf8'));
  assert.deepEqual(actual.nodes.find(node => node.id === dbId), { ...operation.node, id: dbId });
  assert.deepEqual(actual.edges.find(edge => edge.id === 'api-to-db'), { ...operation.edge, to: dbId });
  assert.deepEqual({ ...afterCli, nodes: afterCli.nodes.filter(node => node.id !== dbId), edges: afterCli.edges.filter(edge => edge.id !== 'api-to-db'),
    layout: Object.fromEntries(Object.entries(afterCli.layout).filter(([id]) => id !== dbId)) }, moved);
  const updated = structuredClone(actual);
  updated.edges.find(edge => edge.id === 'api-to-db').props.description = 'Updated by an external writer';
  await writeFile(`${file}.tmp`, JSON.stringify(updated));
  await rename(`${file}.tmp`, file);
  await caption.getByText('Updated by an external writer', { exact: true }).waitFor();
  assert.equal(await transform(), view, 'Automatic refresh must preserve pan and zoom');
  assert.deepEqual(await position(api), draft);
  assert.deepEqual(await position(db), updated.layout[dbId]);
  assert.equal(await pending.count(), 0);
  const updatedBytes = await readFile(file);
  await page.reload();
  const web = canvas.getByTestId(`rf__node-${webId}`);
  await web.click();
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.keyboard.down(modifier);
  try { await api.click(); } finally { await page.keyboard.up(modifier); }
  await canvas.getByRole('button', { name: 'Zoom Out', exact: false }).click();
  assert.deepEqual(await readFile(file), updatedBytes, 'Opening, selection and zoom do not save');
  await api.focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  const keyboardLayout = { ...updated.layout };
  for (const id of [apiId, webId]) keyboardLayout[id] = { x: updated.layout[id].x + 5, y: updated.layout[id].y + 10 };
  await waitForLayout(file, keyboardLayout);
  assert.deepEqual(await position(api), keyboardLayout[apiId]);
  assert.deepEqual(await position(web), keyboardLayout[webId]);

  const openCanvas = zones.nth(1).getByRole('button', { name: 'Canvas', exact: true });
  const closeCanvas = zones.nth(1).getByRole('button', { name: 'Close architecture', exact: true });
  const beforeFit = await transform();
  assert.equal(await canvas.getByRole('button', { name: /^Fit diagram/ }).count(), 1);
  await canvas.getByTestId('rf__controls').getByRole('button', { name: 'Fit diagram (0)', exact: true }).click();
  await page.waitForFunction(value => document.querySelector('.canvas-flow .react-flow__viewport').style.transform !== value, beforeFit);
  const fitted = await transform();
  await canvas.getByRole('button', { name: 'Zoom Out', exact: false }).click();
  await page.waitForFunction(value => document.querySelector('.canvas-flow .react-flow__viewport').style.transform !== value, fitted);
  const beforeShortcut = await transform();
  const bytesBeforeShortcut = await readFile(file);
  await canvas.getByRole('button', { name: 'Add card', exact: true }).click();
  const addCard = page.getByRole('dialog', { name: 'Add card' });
  const cardName = addCard.getByRole('textbox', { name: 'Card name' });
  await cardName.press('0');
  assert.equal(await cardName.inputValue(), '0');
  await addCard.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await transform(), beforeShortcut, 'Typing 0 into an editor must not fit the diagram');
  await canvas.locator('.react-flow__pane').click({ position: { x: 8, y: 8 } });
  assert.ok(await canvas.locator('.canvas-flow').evaluate(el => el === document.activeElement), 'Clicking empty canvas focuses the diagram');
  await page.keyboard.press('0');
  await page.waitForFunction(value => document.querySelector('.canvas-flow .react-flow__viewport').style.transform === value, fitted);
  assert.deepEqual(await readFile(file), bytesBeforeShortcut, 'Fit via the keyboard only changes the viewport');
  await drag(page, db, 0, 55);
  const dbDraft = await position(db);
  assert.ok(dbDraft.y > actual.layout[dbId].y);
  await closeCanvas.click();
  await openCanvas.click();
  await picker.selectOption(name);
  await waitForLayout(file, { ...keyboardLayout, [dbId]: dbDraft });
  assert.deepEqual(await position(db), dbDraft, 'Closing a module does not cancel a completed move');
  await canvas.getByRole('button', { name: 'Fit diagram (0)', exact: true }).click();

  const conflict = JSON.parse(await readFile(file, 'utf8'));
  conflict.layout[apiId] = { x: keyboardLayout[apiId].x + 40, y: keyboardLayout[apiId].y };
  const conflictingBytes = JSON.stringify(conflict);
  await drag(page, api, 0, 60, async () => {
    await writeFile(`${file}.tmp`, conflictingBytes);
    await rename(`${file}.tmp`, file);
    await pending.waitFor();
    assert.notDeepEqual(await position(api), conflict.layout[apiId], 'Watch updates must not replace an active drag');
  });
  const conflictingDraft = await position(api);
  assert.ok(conflictingDraft.y > keyboardLayout[apiId].y);
  const conflictAlert = canvas.getByRole('alert').filter({ hasText: `${apiId} was moved to a different position on disk` });
  await conflictAlert.waitFor();
  await closeCanvas.click();
  await openCanvas.click();
  await picker.selectOption(name);
  await conflictAlert.waitFor();
  assert.deepEqual(await position(api), conflictingDraft);
  assert.equal(await readFile(file, 'utf8'), conflictingBytes);
  await canvas.getByRole('button', { name: 'Retry autosave' }).waitFor();
  await canvas.getByRole('button', { name: 'Refresh from disk' }).click();
  await canvas.getByRole('button', { name: 'Keep editing' }).click();
  assert.deepEqual(await position(api), conflictingDraft);
  await canvas.getByRole('button', { name: 'Refresh from disk' }).click();
  await canvas.getByRole('button', { name: 'Discard changes and refresh' }).click();
  await canvas.getByText('Refreshed from disk.').waitFor();
  assert.deepEqual(await position(api), conflict.layout[apiId]);
  assert.equal(await canvas.getByRole('button', { name: 'Retry autosave' }).count(), 0);
  await pending.waitFor({ state: 'hidden' });

  const fitDiagram = canvas.getByTestId('rf__controls').getByRole('button', { name: 'Fit diagram (0)', exact: true });
  const blankCanvas = () => canvas.locator('.react-flow__pane').click({ position: { x: 8, y: 8 } });
  await fitDiagram.click();
  await blankCanvas();
  await web.click();
  const layoutSelection = canvas.getByRole('button', { name: 'Auto-layout selection', exact: true });
  assert.ok(await layoutSelection.isDisabled(), 'One selected card must not fall back to arranging everything');
  await page.keyboard.down(modifier);
  try { await api.click(); } finally { await page.keyboard.up(modifier); }
  await layoutSelection.click();
  await canvas.getByText('Autosaved.', { exact: true }).waitFor();
  const partialLayout = JSON.parse(await readFile(file, 'utf8')).layout;
  assert.deepEqual(partialLayout[dbId], conflict.layout[dbId], 'Auto-layout selection leaves other cards where they are');
  assert.notDeepEqual(partialLayout[apiId], conflict.layout[apiId]);
  for (const axis of ['x', 'y']) {
    assert.equal(Math.min(partialLayout[apiId][axis], partialLayout[webId][axis]), Math.min(conflict.layout[apiId][axis], conflict.layout[webId][axis]));
  }
  const otherDirection = await direction.inputValue() === 'LR' ? 'TB' : 'LR';
  await direction.selectOption(otherDirection);
  await page.waitForFunction(({ testId, previous }) => {
    const node = document.querySelector(`[data-testid="${testId}"]`);
    if (!node) return false;
    const position = new DOMMatrix(node.style.transform);
    return Math.round(position.e) !== previous.x || Math.round(position.f) !== previous.y;
  }, { testId: `rf__node-${apiId}`, previous: partialLayout[apiId] });
  await canvas.getByText('Autosaved.', { exact: true }).waitFor();
  const rotated = JSON.parse(await readFile(file, 'utf8')).layout;
  assert.deepEqual(rotated[dbId], conflict.layout[dbId], 'Changing auto-layout direction still respects the selection');
  assert.equal(rotated[apiId][otherDirection === 'TB' ? 'x' : 'y'], rotated[webId][otherDirection === 'TB' ? 'x' : 'y']);

  await fitDiagram.click();
  await blankCanvas();
  await canvas.getByRole('button', { name: 'Auto-layout', exact: true }).click();
  await canvas.getByText('Autosaved.', { exact: true }).waitFor();
  const arranged = JSON.parse(await readFile(file, 'utf8'));
  assert.notDeepEqual(arranged.layout[dbId], conflict.layout[dbId], 'Without a selection, auto-layout still arranges the whole diagram');
  assert.deepEqual(arranged.layout, { [apiId]: await position(api), [webId]: await position(web), [dbId]: await position(db) });
  const left = piZone.getByRole('region', { name: 'Canvas' });
  await piZone.getByRole('button', { name: 'Add module' }).click();
  await page.getByRole('button', { name: 'Canvas', exact: true }).click();
  await left.getByRole('button', { name: 'New canvas' }).click();
  await createPopup.getByRole('textbox', { name: 'Canvas name' }).fill('artefacts/new/dependencies');
  await createPopup.getByRole('button', { name: 'Create canvas', exact: true }).click();
  await left.getByText(/^This canvas is empty/).waitFor();
  const secondFile = path.join(cwd, 'artefacts/new/dependencies.canvas.json');
  const secondBytes = await readFile(secondFile);
  async function checkDocumentTabs() {
    await piZone.getByRole('tab', { name: 'artefacts/new/dependencies', exact: true }).waitFor();
    await zones.nth(1).getByRole('tab', { name: 'architecture', exact: true }).waitFor();
    assert.equal(await picker.count(), 0);
  }
  await checkDocumentTabs();
  await page.reload();
  await left.getByText(/^This canvas is empty/).waitFor();
  await api.waitFor();
  await checkDocumentTabs();
  assert.deepEqual(await readFile(secondFile), secondBytes);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), arranged);
  await assert.rejects(page.evaluate(() => window.workspace.readCanvas('/another/root', 'sample', 'architecture.canvas.json')), /Invalid canvas scope/);
  await assert.rejects(page.evaluate(root => window.workspace.createCanvas(root, '../elsewhere', 'architecture.canvas.json', false), root), /Invalid canvas scope/);
  await assert.rejects(page.evaluate(root => window.workspace.readCanvas(root, 'sample', '../outside.canvas.json'), root), /lowercase letters/);

  await api.click();
  await canvas.getByRole('button', { name: 'Edit details' }).click();
  const nodeEditor = page.getByRole('dialog', { name: 'Edit node' });
  const nodeDescription = '**Routes incoming requests**\nOwned by Platform\n\n- `platform`\n- [Runbook](https://example.invalid/runbook)';
  await nodeEditor.getByRole('textbox', { name: 'Description (optional)' }).fill(nodeDescription);
  const json = nodeEditor.getByRole('textbox', { name: 'Additional properties (JSON)' });
  const replaceJson = async raw => {
    await json.focus();
    await json.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');
    await page.keyboard.insertText(raw);
  };
  await replaceJson('{"owners":');
  await nodeEditor.locator('.squiggly-error').first().waitFor();
  const existingProps = arranged.nodes.find(node => node.id === apiId).props;
  const { name: cardTitle, description: _description, ...extraProps } = existingProps;
  await replaceJson(JSON.stringify({ ...extraProps, owners: ['platform'] }));
  await nodeEditor.getByRole('button', { name: 'Apply' }).click();
  await nodeEditor.waitFor({ state: 'hidden' });
  const savedDiagram = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(savedDiagram.nodes.find(node => node.id === apiId).props,
    { ...extraProps, name: cardTitle, description: nodeDescription, owners: ['platform'] });
  assert.deepEqual(savedDiagram.layout, arranged.layout);
  await descriptionIcon.waitFor();
  const tooltip = page.getByRole('tooltip');
  assert.equal(await tooltip.count(), 0);
  await descriptionIcon.hover();
  await tooltip.waitFor();
  assert.equal(await tooltip.locator('strong').textContent(), 'Routes incoming requests');
  assert.equal(await tooltip.locator('li code').textContent(), 'platform');
  await tooltip.getByText('Runbook', { exact: true }).waitFor();
  assert.equal(await tooltip.getByRole('link').count(), 0, 'A hover tooltip renders link text without an interactive control');
  await page.mouse.move(2, 2, { steps: 8 });
  await tooltip.waitFor({ state: 'hidden' });
  await descriptionIcon.focus();
  await tooltip.waitFor();
  await descriptionIcon.press('Escape');
  await tooltip.waitFor({ state: 'hidden' });

  await desktop.evaluate(({ shell }) => {
    globalThis.canvasNodeOpenedLinks = [];
    shell.openExternal = async href => { globalThis.canvasNodeOpenedLinks.push(href); };
  });
  const prUrl = 'https://github.com/acme/platform/pull/42/files';
  const jiraUrl = 'https://acme.atlassian.net/browse/OPS-314';
  const genericUrl = `https://example.com/runbooks/${'postgresql-'.repeat(12)}`;
  const linkedGraph = structuredClone(savedDiagram);
  const urlByNode = { [apiId]: prUrl, [webId]: jiraUrl, [dbId]: genericUrl };
  const longTitle = 'PostgreSQL database migrations and audit logging across all environments';
  for (const node of linkedGraph.nodes) {
    node.props.url = urlByNode[node.id];
    if (node.id === dbId) {
      node.size = { width: 112, height: 48 };
      node.style = { ...node.style, width: 4 };
      node.props.name = longTitle;
    }
  }
  await writeFile(`${file}.tmp`, JSON.stringify(linkedGraph));
  await rename(`${file}.tmp`, file);
  const pr = api.getByRole('link', { name: 'GitHub pull request #42' });
  const jira = web.getByRole('link', { name: 'Jira issue OPS-314' });
  const generic = db.getByRole('link', { name: genericUrl, exact: true });
  await pr.locator('[data-brand="github"]').waitFor();
  await jira.locator('[data-brand="jira"]').waitFor();
  assert.equal(await pr.textContent(), '#42');
  assert.equal(await jira.textContent(), 'OPS-314');
  assert.equal(await generic.getAttribute('title'), genericUrl);
  const title = db.getByText(longTitle, { exact: true });
  assert.equal(await title.getAttribute('title'), longTitle);
  const titleRows = await title.evaluate(element => {
    const card = element.closest('.react-flow__node');
    const measure = () => {
      const style = getComputedStyle(element);
      const titleBox = element.getBoundingClientRect();
      const tags = card.querySelector('.canvas-card-tags').getBoundingClientRect();
      return { limit: Number(style.webkitLineClamp), lines: element.offsetHeight / parseFloat(style.lineHeight),
        aboveTags: titleBox.bottom <= tags.top + 0.1 };
    };
    const compact = measure();
    const before = card.style.height;
    try {
      card.style.height = '90px';
      return { compact, taller: measure() };
    } finally { card.style.height = before; }
  });
  assert.deepEqual(titleRows.compact, { limit: 1, lines: 1, aboveTags: true });
  assert.ok(titleRows.taller.limit > 1 && titleRows.taller.lines === titleRows.taller.limit && titleRows.taller.aboveTags,
    'The title grows by complete lines while staying above the footer');
  assert.equal(await generic.evaluate(link => {
    const tag = link.previousElementSibling;
    const card = link.closest('.react-flow__node');
    const linkBox = link.getBoundingClientRect();
    const tagBox = tag?.getBoundingClientRect();
    const cardBox = card.getBoundingClientRect();
    return tag?.textContent === 'Database' && tagBox.bottom <= linkBox.top + 0.1
      && tagBox.top > cardBox.top && linkBox.bottom <= cardBox.bottom;
  }), true, 'Even on a compact card the tag row precedes a separate, visible link row');
  assert.equal(await generic.locator('span').evaluate(span => {
    const style = getComputedStyle(span);
    return style.whiteSpace === 'nowrap' && style.textOverflow === 'ellipsis' && span.scrollWidth > span.clientWidth;
  }), true, 'A long URL is clipped to one visible line');
  await canvas.getByTestId('rf__controls').getByRole('button', { name: 'Fit diagram (0)', exact: true }).click();
  await pr.click();
  await jira.press('Enter');
  await generic.click();
  const openedLinks = await desktop.evaluate(async () => {
    const deadline = Date.now() + 2000;
    while (globalThis.canvasNodeOpenedLinks.length < 3 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    return globalThis.canvasNodeOpenedLinks;
  });
  assert.deepEqual(openedLinks, [prUrl, jiraUrl, genericUrl]);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), linkedGraph, 'Opening links does not change the Canvas');
  const openedCanvas = await hostCanvas('open', { file: inspectionName });
  assert.equal(openedCanvas.canvas?.openRequested, true, openedCanvas.error);
  const inspectTab = piZone.getByRole('tab', { name: 'artefacts/diagnostics/layout-check', exact: true });
  const inspectView = left.locator('.react-flow__viewport');
  await left.getByTestId(`rf__node-${aliases.a}`).waitFor();
  assert.equal(await inspectTab.getAttribute('aria-selected'), 'true');
  const inspectTransform = () => inspectView.evaluate(el => el.style.transform);
  const findInspectionView = ({ id, transform }) => [...document.querySelectorAll('.react-flow__viewport')]
    .some(element => element.querySelector(`[data-id="${id}"]`) && element.style.transform !== transform);
  const beforeZoom = await inspectTransform();
  await left.getByRole('button', { name: 'Zoom Out', exact: false }).click();
  await page.waitForFunction(findInspectionView, { id: aliases.a, transform: beforeZoom });
  const zoomedInspection = await inspectTransform();
  const dependencies = piZone.getByRole('tab', { name: 'artefacts/new/dependencies', exact: true });
  await dependencies.click();
  assert.equal((await hostCanvas('open', { file: inspectionName })).canvas?.fit, false);
  await left.getByTestId(`rf__node-${aliases.a}`).waitFor();
  assert.equal(await inspectTransform(), zoomedInspection, 'Opening an existing module without fit preserves its viewport');
  assert.equal((await hostCanvas('open', { file: inspectionName, fit: true })).canvas?.fit, true);
  await page.waitForFunction(findInspectionView, { id: aliases.a, transform: zoomedInspection });
  assert.deepEqual(await readFile(inspectionFile), inspectionBytes, 'Opening and fitting do not save or arrange the diagram');
  const movedArtifact = left.getByTestId(`rf__node-${aliases.c}`);
  await drag(page, movedArtifact, -15, 25);
  await left.getByText('Autosaved.', { exact: true }).waitFor();
  const artifact = JSON.parse(await readFile(inspectionFile, 'utf8'));
  assert.notDeepEqual(artifact.layout[aliases.c], { x: 420, y: 100 });
  assert.deepEqual(artifact.layout[aliases.c], await position(movedArtifact));
  artifact.nodes.find(n => n.id === aliases.c).props.name = 'Artifact edited externally';
  await writeFile(`${inspectionFile}.tmp`, JSON.stringify(artifact));
  await rename(`${inspectionFile}.tmp`, inspectionFile);
  await movedArtifact.getByText('Artifact edited externally', { exact: true }).waitFor();
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), linkedGraph, 'Autosave and watching a nested artifact do not touch the root document');
  assert.deepEqual(errors, []);
});
