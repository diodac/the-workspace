import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { isNodeId } from '../shared/canvas.mts';
import { createPiCanvasHandler, type PiCanvasPresentation } from './pi-canvas';
import { createTaskCanvas } from './task-canvas';

const file = 'architecture.canvas.json';
const signal = new AbortController().signal;
const create = { action: 'create', file, operations: [
  { kind: 'add-node', alias: 'web', title: 'Web', labels: ['Frontend'], description: 'Public entry', url: 'https://example.com/', style: { fill: 'blue' }, x: -210, y: 120, width: 250 },
  { kind: 'add-node', alias: 'api', title: 'API', x: 120, y: 170 },
  { kind: 'add-edge', alias: 'request', from: '$web', to: '$api', label: 'CALLS', description: 'HTTPS', style: { stroke: 'green', width: 2 } },
] };
async function fixture(t: TestContext, presentation?: PiCanvasPresentation) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'workspace-pi-canvas-')));
  t.after(() => rm(root, { force: true, recursive: true }));
  const directory = (id: string) => join(root, 'tasks', id);
  for (const id of ['one', 'two']) await mkdir(directory(id), { recursive: true });
  const api = createTaskCanvas({ listTasks: async () => ({ root, tasks: [] }), readTask: async (_root, id) => ({
    id, directory: directory(id), title: id, error: null, archived: false, tags: [], markdown: '# Task',
  }) });
  let active = true;
  const identify = async (token: string, signal: AbortSignal) => {
    if (!['one', 'two'].includes(token)) throw new Error('Not a live Pi in a task.');
    return { root, taskId: token, checkScope() { signal.throwIfAborted(); if (!active) throw new Error('Scope changed.'); } };
  };
  const handle = createPiCanvasHandler(api, identify, presentation);
  return { api, root, handle, deactivate: () => { active = false; }, disk: (id = 'one') => join(directory(id), file),
    call: (request: unknown, task = 'one') => handle(task, request, signal),
    read: (id = 'one') => api.read(root, id, file, () => {}),
  };
}

test('Pi creates and edits a native graph with local aliases and one undo entry; existing geometry is preserved', async t => {
  const { call, read, api, root } = await fixture(t);
  const created = await call(create);
  assert.ok(created && 'aliases' in created);
  const { aliases: { web, api: apiId, request }, revision } = created;
  assert.ok(isNodeId(web) && isNodeId(apiId));
  const readResult = await call({ action: 'read', file, view: 'full' });
  assert.ok(readResult && 'diagram' in readResult);
  const { diagram, defaultCardSize } = readResult;
  assert.equal(readResult.revision, revision);
  assert.deepEqual(defaultCardSize, { width: 172, height: 68 });
  assert.deepEqual(diagram.layout, { [web]: { x: -210, y: 120 }, [apiId]: { x: 120, y: 170 } });
  assert.deepEqual(diagram.nodes.find(n => n.id === web), { id: web, labels: ['Frontend'], size: { width: 250, height: 68 },
    props: { name: 'Web', url: 'https://example.com/', description: 'Public entry' }, style: { fill: 'blue' } });
  assert.deepEqual(diagram.edges[0], { id: request, from: web, to: apiId, label: 'CALLS', props: { description: 'HTTPS' }, style: { stroke: 'green', width: 2 } });
  const update = await call({ action: 'edit', file, revision, operations: [
    { kind: 'update-node', id: web, title: 'Gateway', url: '', style: {}, height: 100 },
    { kind: 'update-node', id: apiId, x: 160 },
    { kind: 'update-edge', id: request, from: apiId, to: web, label: 'RETURNS', description: '' },
    { kind: 'add-node', alias: 'worker', title: 'Worker', x: 380, y: 90 },
    { kind: 'add-edge', alias: 'job', from: apiId, to: '$worker' },
    { kind: 'delete-edge', id: '$job' },
    { kind: 'delete-node', id: '$worker' },
  ] });
  const next = (await read())!;
  assert.ok(update && 'aliases' in update);
  assert.equal(next.revision, update.revision);
  assert.deepEqual(next.diagram.layout, { [web]: diagram.layout[web], [apiId]: { x: 160, y: 170 } });
  assert.deepEqual(next.diagram.nodes.find(n => n.id === web), { id: web, size: { width: 250, height: 100 }, labels: ['Frontend'], props: { name: 'Gateway', description: 'Public entry' } });
  assert.deepEqual(next.diagram.edges[0], { ...diagram.edges[0], from: apiId, to: web, label: 'RETURNS', props: {} });
  assert.deepEqual((await api.edit(root, 'one', file, next.revision, { kind: 'undo' }, () => {})).diagram, diagram);
  const removed = await call({ action: 'edit', file, revision, operations: [{ kind: 'delete-node', id: web }] });
  assert.ok(removed && 'aliases' in removed);
  assert.deepEqual((await read())?.diagram.edges, []);
});

test('conflicts, bad references, invalid style, locks and name collisions leave bytes unchanged', async t => {
  const { call, disk } = await fixture(t);
  const bad = { kind: 'add-edge', alias: 'broken', from: '$web', to: '$missing' };
  await assert.rejects(call({ ...create, operations: [...create.operations, bad] }), /operation 4.*Unknown node reference: \$missing/);
  await assert.rejects(readFile(disk()), { code: 'ENOENT' });
  const created = await call(create);
  assert.ok(created && 'aliases' in created);
  const bytes = await readFile(disk());
  await assert.rejects(call(create), /already exists/);
  const op = { kind: 'update-node', id: created.aliases.web, title: 'Changed' };
  const edit = (revision: string, ...operations: object[]) => call({ action: 'edit', file, revision, operations });
  await assert.rejects(edit(created.revision, op, bad), /Unknown node reference/);
  await assert.rejects(edit(created.revision, op, { ...op, style: { fill: 'not-a-color' } }), /Invalid canvas style/);
  await assert.rejects(edit(created.revision, { ...op, url: 'javascript:alert(1)' }), /HTTP/);
  await writeFile(`${disk()}.lock`, '');
  await assert.rejects(edit(created.revision, op), /write is in progress/);
  assert.deepEqual(await readFile(disk()), bytes);
  await rm(`${disk()}.lock`);
  const concurrent = await Promise.allSettled([edit(created.revision, op), edit(created.revision, { ...op, title: 'Other' })]);
  assert.equal(concurrent.filter(x => x.status === 'fulfilled').length, 1);
  assert.match(String(concurrent.find(x => x.status === 'rejected')?.reason), /changed on disk/);
  await assert.rejects(call({ action: 'read', file, revision: created.revision, offset: 1 }), /offset 0/);
});

test('caller scope, not a supplied path or task ID, selects the file for every action', async t => {
  const { call, disk, deactivate } = await fixture(t);
  await call(create, 'two');
  assert.deepEqual(await call({ action: 'list' }), { files: [], nextOffset: null });
  assert.deepEqual(await call({ action: 'list' }, 'two'), { files: [file], nextOffset: null });
  await assert.rejects(call({ action: 'read', file }), /does not exist in this task/);
  await assert.rejects(call({ action: 'read', file, taskId: 'two' }), /Unexpected Canvas request field/);
  await assert.rejects(call({ action: 'read', file: `../two/${file}` }), /lowercase/);
  await assert.rejects(call({ action: 'list' }, 'general'), /Not a live Pi/);
  await symlink(disk('two'), disk());
  await assert.rejects(call({ action: 'read', file }), /symbolic link/);
  await assert.rejects(call(create), /symbolic link/);
  deactivate();
  await assert.rejects(call({ action: 'list' }), /Scope changed/);
});

test('the full diagram request fits one transaction and can be read in revision-pinned pages', async t => {
  const { call } = await fixture(t);
  const operations = Array.from({ length: 42 }, (_, i) => ({ kind: 'add-node', alias: `n${i}`, title: `Node ${i}`, x: i * 275, y: 0 }));
  const edges = Array.from({ length: 28 }, (_, i) => ({ kind: 'add-edge', alias: `e${i}`, from: `$n${i}`, to: `$n${i + 1}` }));
  const created = await call({ action: 'create', file, operations: [...operations, ...edges] });
  assert.ok(created && 'aliases' in created);
  assert.equal(Object.keys(created.aliases).length, 70);
  const full = await call({ action: 'read', file, view: 'full' });
  const compact = await call({ action: 'read', file });
  assert.ok(full && 'diagram' in full);
  assert.ok(compact && 'nodes' in compact);
  assert.equal(full.nextOffset, null);
  assert.equal(compact.nextOffset, null);
  assert.equal(compact.view, 'layout');
  assert.equal(compact.revision, full.revision);
  assert.deepEqual(full.counts, { nodes: 42, edges: 28 });
  assert.deepEqual(compact.counts, full.counts);
  assert.ok(JSON.stringify(compact).length < JSON.stringify(full).length * 0.85);
  const page = await call({ action: 'read', file, limit: 42 });
  assert.ok(page && 'nodes' in page && page.nextOffset === 42);
  const next = await call({ action: 'read', file, offset: page.nextOffset, revision: page.revision });
  assert.ok(next && 'edges' in next && next.nextOffset === null);
  assert.deepEqual(next.edges, compact.edges);
});

test('read keeps the card geometry when large metadata cannot fit a tool response', async t => {
  const { call } = await fixture(t);
  const created = await call({ ...create, operations: create.operations.map(op => op.alias === 'web' ? { ...op, description: '字'.repeat(20_000) } : op) });
  assert.ok(created && 'aliases' in created);
  const pages = await Promise.all([0, 1].map(offset => call({ action: 'read', file, view: 'full', offset, limit: 1 })));
  const offset = pages.findIndex(page => page && 'diagram' in page && page.abbreviatedOffsets?.length);
  const page = pages[offset];
  assert.ok(page && 'diagram' in page);
  assert.deepEqual(page.abbreviatedOffsets, [offset]);
  assert.deepEqual(page.diagram.layout[created.aliases.web], { x: -210, y: 120 });
  assert.deepEqual(page.diagram.nodes[0].size, { width: 250, height: 68 });
  assert.ok(Buffer.byteLength(JSON.stringify(page)) < 46 * 1024);
});

test('default read omits metadata; full read can fetch only selected cards at the same revision', async t => {
  const { call } = await fixture(t);
  const created = await call(create);
  assert.ok(created && 'aliases' in created);
  const { web, api, request } = created.aliases;
  const compact = await call({ action: 'read', file });
  assert.ok(compact && 'nodes' in compact);
  assert.deepEqual(compact.nodes.find(node => node.id === web), { id: web, title: 'Web', x: -210, y: 120, width: 250, height: 68 });
  assert.deepEqual(compact.nodes.find(node => node.id === api), { id: api, title: 'API', x: 120, y: 170, width: 172, height: 68 });
  assert.deepEqual(compact.edges, [{ id: request, from: web, to: api }]);
  const full = await call({ action: 'read', file, view: 'full', nodeIds: [web], revision: compact.revision });
  assert.ok(full && 'diagram' in full);
  assert.equal(full.view, 'full');
  assert.deepEqual(full.diagram.nodes.map(node => node.id), [web]);
  assert.deepEqual(full.diagram.nodes[0].props, { name: 'Web', description: 'Public entry', url: 'https://example.com/' });
  assert.deepEqual(full.diagram.edges, []);
  assert.deepEqual(full.diagram.layout, { [web]: { x: -210, y: 120 } });
  await assert.rejects(call({ action: 'read', file, nodeIds: [web, web] }), /distinct Canvas card IDs/);
  await assert.rejects(call({ action: 'read', file, nodeIds: ['01a23c3b-348d-71b9-964b-ad46c1e503c3'] }), /does not exist in this Canvas/);
  await assert.rejects(call({ action: 'read', file, view: 'unknown' }), /Use layout or full/);
});

test('inspection receives the saved snapshot; only explicit open dispatches a scoped navigation request', async t => {
  const opens: Parameters<NonNullable<PiCanvasPresentation['openCanvas']>>[0][] = [];
  const checks: Parameters<NonNullable<PiCanvasPresentation['inspectCanvas']>>[0][] = [];
  const { call, root, disk } = await fixture(t, {
    openCanvas(request) { opens.push(request); },
    async inspectCanvas(request) { checks.push(request); return { truncated: false, problems: [] }; },
  });
  const result = await call(create);
  assert.ok(result && 'aliases' in result);
  const bytes = await readFile(disk());
  assert.deepEqual(opens, []);
  await assert.rejects(call({ action: 'open', file }, 'two'), /does not exist in this task/);
  await assert.rejects(call({ action: 'check', file }, 'two'), /does not exist in this task/);
  await assert.rejects(call({ action: 'open', file, fit: 'yes' }), /true or false/);
  assert.deepEqual(await call({ action: 'check', file, revision: result.revision }), { file, revision: result.revision, problems: [], truncated: false });
  assert.equal(checks.length, 1);
  assert.equal(checks[0].taskId, 'one');
  assert.equal(checks[0].root, root);
  assert.equal(checks[0].snapshot.revision, result.revision);
  assert.deepEqual(opens, []);
  assert.deepEqual(await call({ action: 'open', file }), { file, openRequested: true, fit: false });
  await call({ action: 'open', file, fit: true });
  assert.deepEqual(opens, [false, true].map(fit => ({ root, taskId: 'one', file, fit })));
  assert.deepEqual(await readFile(disk()), bytes);
});

test('Pi uses exact artifact paths for create, read, edit, inspection and native open', async t => {
  const nested = `artefacts/Diagrams/Process/${file}`;
  const rendered: string[] = [];
  const opened: string[] = [];
  const { call, disk } = await fixture(t, {
    inspectCanvas: async ({ file }) => { rendered.push(file); return { truncated: false, problems: [] }; },
    openCanvas({ file }) { opened.push(file); },
  });
  const invalid = { ...create, file: nested, operations: [...create.operations, { kind: 'add-edge', alias: 'bad', from: '$no', to: '$web' }] };
  await assert.rejects(call(invalid), /Unknown node reference/);
  await assert.rejects(readFile(join(dirname(disk()), 'artefacts')), { code: 'ENOENT' });
  await call(create);
  const nestedResult = await call({ ...create, file: nested });
  assert.ok(nestedResult && 'aliases' in nestedResult);
  assert.deepEqual(await call({ action: 'list' }), { files: [file, nested], nextOffset: null });
  await assert.rejects(call({ action: 'read', file: nested }, 'two'), /does not exist in this task/);
  const edited = await call({ action: 'edit', file: nested, revision: nestedResult.revision,
    operations: [{ kind: 'update-node', id: nestedResult.aliases.web, x: -420 }] });
  assert.ok(edited && 'aliases' in edited);
  const layout = await call({ action: 'read', file: nested, revision: edited.revision });
  assert.ok(layout && 'nodes' in layout);
  assert.equal(layout.nodes.find(card => card.id === nestedResult.aliases.web)!.x, -420);
  await call({ action: 'check', file: nested, revision: edited.revision });
  await call({ action: 'open', file: nested, fit: true });
  assert.deepEqual(rendered, [nested]);
  assert.deepEqual(opened, [nested]);
  const root = await call({ action: 'read', file });
  assert.ok(root && 'nodes' in root && root.nodes.find(card => card.id === nestedResult.aliases.web) === undefined);
});
