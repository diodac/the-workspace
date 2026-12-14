import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createCanvasSync, initialCanvasState, type CanvasSyncState } from '../client/workspace/canvas-sync.mts';
import { addLinked, canonical, canvasNodeEdit, card, emptyCanvas, move, type CanvasPositions } from '../shared/canvas.mts';
import { load, save } from './canvas-file.mts';
import { createTaskCanvas } from './task-canvas';
import type { WorkspaceReader } from './workspace-cli';

const apiId = '01a23c3b-348c-7b46-9400-e2397f738716';
const webId = '01a23c3b-348c-7996-9611-9fe7ab5b8b0a';
const dbId = '01a23c3b-348d-71b9-964b-ad46c1e503c3';

const active = () => {};
const first = 'architecture.canvas.json';
const second = 'dependencies.canvas.json';
const relation = { node: { id: dbId, labels: ['Database'], props: { name: 'PostgreSQL' } },
  edge: { id: 'api-to-db', from: apiId, to: dbId, label: 'READS_WRITES', props: { description: 'Reads and writes data' } } };

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'workspace-canvas-')));
  t.after(() => rm(root, { force: true, recursive: true }));
  const directory = join(root, 'tasks/parent/tasks/child');
  await mkdir(directory, { recursive: true });
  const task = { id: 'child', directory, title: 'Child', error: null as string | null, archived: false, tags: [], markdown: '# Child' };
  const workspace: WorkspaceReader = { listTasks: async () => ({ root, tasks: [task] }), readTask: async () => task };
  const api = createTaskCanvas(workspace);
  return { root, directory, file: join(directory, first), task, api,
    read: (id = 'child') => api.read(root, id, first, active),
    create: (scope = active) => api.create(root, 'child', first, true, scope),
    moveNodes: (revision: string, positions: unknown) => api.move(root, 'child', first, revision, positions, active),
  };
}

test('editing graph items preserves the layout and rejects stale or invalid edits', async t => {
  const { root, api, read, create } = await fixture(t);
  const base = await create();
  const node = base.diagram.nodes.find(n => n.id === apiId)!;
  const edit = (revision: string, change: unknown) => api.edit(root, 'child', first, revision, change, active);
  const renamed = await edit(base.revision, { ...canvasNodeEdit(node), name: 'Gateway', labels: ['Service', 'Gateway'] });
  assert.deepEqual(renamed.diagram.nodes.find(n => n.id === node.id)?.props, { ...node.props, name: 'Gateway' });
  const change = { kind: 'edge', id: 'web-to-api', from: apiId, to: webId, label: 'NOTIFIES', description: 'Sends events', extraPropsJson: '{"retries":3,"config":{"enabled":true,"tags":["test"]}}' };
  await assert.rejects(edit(base.revision, change), /changed while editing/);
  await assert.rejects(edit(renamed.revision, { ...change, to: 'missing' }), /existing node IDs/);
  for (const extraPropsJson of ['{', '[]', 'null', '{"description":"duplicate"}']) {
    await assert.rejects(edit(renamed.revision, { ...change, extraPropsJson }));
  }
  assert.deepEqual(await read(), renamed);
  const updated = await edit(renamed.revision, change);
  assert.deepEqual(updated.diagram.edges.find(e => e.id === change.id), { id: change.id, from: apiId, to: webId, label: 'NOTIFIES', props: { description: 'Sends events', retries: 3, config: { enabled: true, tags: ['test'] } } });
  const cleared = await edit(updated.revision, { ...change, extraPropsJson: '{}' });
  assert.deepEqual(cleared.diagram.edges.find(e => e.id === change.id)?.props, { description: 'Sends events' });
  assert.deepEqual(updated.diagram.layout, base.diagram.layout);
});

test('node descriptions round-trip separately from JSON properties without losing older values', async t => {
  const { root, file, api, read, create } = await fixture(t);
  const { diagram } = await create();
  const props = { name: 'API', description: 'First line\nSecond line', settings: { name: 'Nested', description: 'Nested' } };
  const legacyDescription = { format: 'old', text: 'Keep this' };
  await writeFile(file, canonical({ ...diagram, nodes: diagram.nodes.map(node => node.id === apiId ? { ...node, props }
    : node.id === webId ? { ...node, props: { ...node.props, description: legacyDescription } } : node) }));
  const base = (await read())!;
  const original = base.diagram.nodes.find(node => node.id === apiId)!;
  const draft = canvasNodeEdit(original);
  assert.equal(draft.description, props.description);
  assert.deepEqual(JSON.parse(draft.extraPropsJson), { settings: props.settings });
  const edit = (revision: string, change: unknown) => api.edit(root, 'child', first, revision, change, active);
  for (const key of ['name', 'description']) {
    await assert.rejects(edit(base.revision, { ...draft, extraPropsJson: JSON.stringify({ [key]: 'duplicate' }) }),
      new RegExp(`Edit ${key} in its separate field`));
  }
  await assert.rejects(edit(base.revision, { ...draft, description: 1 }), /Description must be text/);
  const renamed = await edit(base.revision, { ...draft, name: 'Gateway' });
  assert.deepEqual(renamed.diagram.nodes.find(node => node.id === apiId)?.props, { ...props, name: 'Gateway' });
  const cleared = await edit(renamed.revision, { ...draft, name: 'Gateway', description: '' });
  assert.deepEqual(cleared.diagram.nodes.find(node => node.id === apiId)?.props, { name: 'Gateway', settings: props.settings });
  const oldDraft = canvasNodeEdit(cleared.diagram.nodes.find(node => node.id === webId)!);
  const kept = await edit(cleared.revision, { ...oldDraft, name: 'Web renamed' });
  assert.deepEqual(kept.diagram.nodes.find(node => node.id === webId)?.props.description, legacyDescription);
  const replaced = await edit(kept.revision, { ...oldDraft, name: 'Web renamed', description: 'New text' });
  assert.equal(replaced.diagram.nodes.find(node => node.id === webId)?.props.description, 'New text');
});

test('connecting cards creates one directed edge, preserving layout and guarding revisions', async t => {
  const { root, api, read, create } = await fixture(t);
  const original = await create();
  const change = { kind: 'create-edge', id: 'api-to-web', from: apiId, to: webId, label: 'NOTIFIES', description: 'Sends events', extraPropsJson: '{"async":true}' };
  const edit = (revision: string, patch = {}) => api.edit(root, 'child', first, revision, { ...change, ...patch }, active);
  await assert.rejects(edit(original.revision, { to: apiId }), /distinct existing node IDs/);
  const created = await edit(original.revision);
  await assert.rejects(edit(original.revision), /changed while editing/);
  await assert.rejects(edit(created.revision), /Edge ID already exists/);
  const reopened = await read();
  assert.equal(reopened?.revision, created.revision);
  assert.equal(canonical(reopened!.diagram), canonical(created.diagram));
  assert.deepEqual(created.diagram.layout, original.diagram.layout);
  assert.deepEqual(created.diagram.nodes, original.diagram.nodes);
  assert.equal(created.diagram.edges.length, original.diagram.edges.length + 1);
  assert.deepEqual(created.diagram.edges.find(e => e.id === change.id), { id: change.id, from: change.from, to: change.to, label: change.label, props: { async: true, description: change.description } });
});

test('removing an edge keeps its endpoints; removing a node deletes its incident edges and layout only', async t => {
  const { root, api, create } = await fixture(t);
  const edit = (revision: string, change: unknown) => api.edit(root, 'child', first, revision, change, active);
  const base = await create();
  const created = await edit(base.revision, { kind: 'create-edge', id: 'api-to-web', from: apiId, to: webId, label: 'NOTIFIES', description: '', extraPropsJson: '{}' });
  const removed = await edit(created.revision, { kind: 'delete', target: 'edge', id: 'api-to-web' });
  assert.deepEqual(removed.diagram, base.diagram);
  const del = { kind: 'delete', target: 'node', id: apiId };
  await assert.rejects(edit(created.revision, del), /changed while editing/);
  const one = await edit(removed.revision, del);
  assert.deepEqual(one.diagram.nodes.map(n => n.id), [webId]);
  assert.deepEqual(one.diagram.edges, []);
  assert.deepEqual(one.diagram.layout, { [webId]: base.diagram.layout[webId] });
});

test('undo walks local edits and moves, restores incident edges and stops at external changes', async t => {
  const { root, file, api, create, read, moveNodes } = await fixture(t);
  const base = await create();
  const edit = (revision: string, change: unknown) => api.edit(root, 'child', first, revision, change, active);
  const moved = await moveNodes(base.revision, { [apiId]: { x: 45, y: 80 } });
  const deleted = await edit(moved.revision, { kind: 'delete', target: 'node', id: apiId });
  const restored = await edit(deleted.revision, { kind: 'undo' });
  assert.deepEqual(restored, moved);
  assert.deepEqual(await edit(restored.revision, { kind: 'undo' }), base);
  assert.equal(base.canUndo, false);
  const local = await moveNodes(base.revision, { [webId]: { x: 10, y: 10 } });
  const disk = load(file);
  const external = save(file, disk, addLinked(disk.diagram, relation));
  await assert.rejects(edit(local.revision, { kind: 'undo' }), /changed while editing/);
  assert.equal((await read())?.canUndo, false);
  await assert.rejects(edit(external.etag, { kind: 'undo' }), /No local change/);
  assert.equal(load(file).etag, external.etag);
});

test('desktop creates the first card and a positioned card without connections; undo removes only the latter', async t => {
  const { root, api } = await fixture(t);
  const empty = await api.create(root, 'child', first, false, active);
  const edit = (revision: string, change: unknown) => api.edit(root, 'child', first, revision, change, active);
  const request = { kind: 'create-node', name: ' deploy-service ', position: null };
  const one = await edit(empty.revision, request);
  assert.equal(one.diagram.nodes[0].props.name, 'deploy-service');
  assert.equal(one.diagram.nodes[0].id.split('-')[2][0], '7');
  await assert.rejects(edit(empty.revision, request), /changed while editing/);
  await assert.rejects(edit(one.revision, { ...request, name: ' ' }), /card name/);
  const position = { x: -45, y: 120 };
  const two = await edit(one.revision, { ...request, name: 'verify', position });
  const id = two.diagram.nodes.find(n => n.props.name === 'verify')!.id;
  assert.deepEqual(two.diagram.layout, { ...one.diagram.layout, [id]: position });
  assert.deepEqual(two.diagram.edges, []);
  assert.deepEqual(await edit(two.revision, { kind: 'undo' }), one);
});

test('dropping a connection creates a positioned card and outgoing edge in one undo step', async t => {
  const { root, api, create, read } = await fixture(t);
  const base = await create();
  const edit = (revision: string, change: unknown) => api.edit(root, 'child', first, revision, change, active);
  const request = { kind: 'create-connected-node', name: ' Worker ', from: apiId, position: { x: -180, y: 240 } };
  await assert.rejects(edit(base.revision, { ...request, from: dbId }), /existing node IDs/);
  assert.deepEqual(await read(), base);
  const saved = await edit(base.revision, request);
  const node = saved.diagram.nodes.find(n => !base.diagram.layout[n.id])!;
  assert.equal(node.props.name, 'Worker');
  assert.equal(saved.diagram.edges.find(e => e.to === node.id)?.label, 'LINKED_WITH');
  assert.deepEqual(saved.diagram.layout, { ...base.diagram.layout, [node.id]: request.position });
  assert.equal(saved.diagram.edges.length, base.diagram.edges.length + 1);
  assert.ok(saved.diagram.edges.some(e => e.from === apiId && e.to === node.id));
  await assert.rejects(edit(base.revision, request), /changed while editing/);
  assert.deepEqual(await edit(saved.revision, { kind: 'undo' }), base);
});

test('duplicate copies presentation and metadata without connections; one undo restores the original', async t => {
  const { root, api, create } = await fixture(t);
  const edit = (revision: string, change: unknown) => api.edit(root, 'child', first, revision, change, active);
  const resized = await edit((await create()).revision, { kind: 'resize', id: apiId, size: { width: 300, height: 130 }, position: { x: -40, y: -70 } });
  const base = await edit(resized.revision, { kind: 'style', target: 'node', id: apiId, style: { fill: 'blue' } });
  const request = { kind: 'duplicate-node', id: apiId };
  await assert.rejects(edit(resized.revision, request), /changed while editing/);
  const next = await edit(base.revision, request);
  const source = base.diagram.nodes.find(n => n.id === apiId)!;
  const copy = next.diagram.nodes.find(n => !base.diagram.layout[n.id])!;
  assert.deepEqual(copy, { ...source, id: copy.id, props: { ...source.props, name: `${source.props.name} (copy)` } });
  assert.ok(next.diagram.layout[copy.id].x >= base.diagram.layout[apiId].x + 300);
  assert.deepEqual(next.diagram.edges, base.diagram.edges);
  assert.deepEqual(await edit(next.revision, { kind: 'undo' }), base);
});

test('batch adds a named sequence atomically and leaves original geometry intact', async t => {
  const { root, api, create } = await fixture(t);
  const base = await create();
  const edit = (revision: string, change: unknown) => api.edit(root, 'child', first, revision, change, active);
  const op = { kind: 'batch', names: ['build', 'deploy', 'verify'], anchor: apiId, mode: 'chain', direction: 'LR' };
  await assert.rejects(edit(base.revision, { ...op, names: ['ok', ' '] }), /names/);
  const saved = await edit(base.revision, op);
  let previous = apiId;
  for (const name of op.names) {
    const n = saved.diagram.nodes.find(n => n.props.name === name)!;
    assert.ok(saved.diagram.edges.some(e => e.to === n.id && e.from === previous && e.label === 'LINKED_WITH'));
    previous = n.id;
  }
  for (const n of base.diagram.nodes) assert.deepEqual(saved.diagram.layout[n.id], base.diagram.layout[n.id]);
  await assert.rejects(edit(base.revision, op), /changed while editing/);
  assert.deepEqual(await edit(saved.revision, { kind: 'undo' }), base);
});

test('workshop collision preserves both sources, persists ink and can undo the entire synthesis', async t => {
  const { root, api, create, read } = await fixture(t);
  const base = await create();
  const edit = (revision: string, change: unknown) => api.edit(root, 'child', first, revision, change, active);
  const sources = base.diagram.nodes.slice(0,2).map(n=>n.id);
  const note = { lane: 'ideas', pinned: false, body: 'A new perspective\nSecond line', ink: [[[10,20],[30,40]]] };
  const op = { kind:'workshop', id:null, sources, name:'Hybrid', note };
  await assert.rejects(edit(base.revision, {...op,sources:[sources[0],sources[0]]}), /different existing/);
  await assert.rejects(edit(base.revision, {...op,note:{...note,ink:[[[999,0]]]}}), /valid note/);
  const next=await edit(base.revision,op), child=next.diagram.nodes.find(n=>n.props.name==='Hybrid')!;
  assert.deepEqual(child.props.workshop,note);
  assert.deepEqual(new Set(next.diagram.edges.filter(e=>e.to===child.id && e.label==='INSPIRES').map(e=>e.from)),new Set(sources));
  const disk = await read();
  assert.equal(disk?.revision,next.revision);
  assert.deepEqual(disk?.diagram.nodes.find(n=>n.id===child.id)?.props.workshop,note);
  await assert.rejects(edit(base.revision,op),/changed while editing/);
  assert.deepEqual(await edit(next.revision,{kind:'undo'}),base);
});

test('selection styles edit only one property across cards and edges in one undo step', async t => {
  const {root,api,create}=await fixture(t);
  const edit=(revision:string,change:unknown)=>api.edit(root,'child',first,revision,change,active);
  const initial=await create(), edge=initial.diagram.edges[0];
  const base=await edit(initial.revision,{kind:'style',target:'node',id:apiId,style:{stroke:'blue',fill:'red'}});
  const op={kind:'selection-style',nodes:[apiId],edges:[edge.id],key:'fill',value:'green'};
  const changed=await edit(base.revision,op);
  assert.deepEqual(changed.diagram.nodes.find(n=>n.id===apiId)?.style,{stroke:'blue',fill:'green'});
  assert.equal(changed.diagram.edges[0].style?.fill,'green');
  await assert.rejects(edit(changed.revision,{...op,edges:['missing']}),/no longer exists/);
  assert.deepEqual(await edit(changed.revision,{kind:'undo'}),base);
});

test('corner resize persists position and dimensions together; one undo restores both', async t => {
  const { root, api, read, create } = await fixture(t);
  const base = await create();
  const resize = (revision: string, width: number) => api.edit(root, 'child', first, revision, { kind: 'resize', id: apiId, size: { width, height: 130 }, position: { x: -40, y: -70 } }, active);
  await assert.rejects(resize(base.revision, -1), /Invalid node width/);
  const changed = await resize(base.revision, 300);
  const expected = structuredClone(base.diagram);
  expected.layout[apiId] = { x: -40, y: -70 };
  expected.nodes.find(n => n.id === apiId)!.size = { width: 300, height: 130 };
  assert.deepEqual((await read())?.diagram, expected);
  await assert.rejects(resize(base.revision, 400), /changed while editing/);
  assert.deepEqual(await api.edit(root, 'child', first, changed.revision, { kind: 'undo' }, active), base);
});

test('style edits round-trip via disk without changing content or geometry', async t => {
  const { root, api, read, create } = await fixture(t);
  const original = await create();
  let snapshot = original;
  for (const [target, id] of [['node', apiId], ['edge', 'web-to-api']] as const) {
    const edit = (style: unknown) => api.edit(root, 'child', first, snapshot.revision, { kind: 'style', target, id, style }, active);
    const style = { fill: 'teal', stroke: 'blue', width: 4 };
    snapshot = await edit(style);
    assert.deepEqual((target === 'node' ? snapshot.diagram.nodes : snapshot.diagram.edges).find(el => el.id === id)?.style, style);
    assert.deepEqual(await read(), snapshot);
    assert.deepEqual(snapshot.diagram.layout, original.diagram.layout);
    await assert.rejects(edit({ fill: 'url(example)' }), /Invalid canvas style/);
    await assert.rejects(edit({ width: 100 }), /Invalid canvas style/);
    snapshot = await edit({});
    assert.deepEqual(snapshot.diagram, original.diagram);
  }
});

async function canvasClient(root: string, api: ReturnType<typeof createTaskCanvas>) {
  let state = initialCanvasState;
  let markReady!: () => void;
  const ready = new Promise<void>(resolve => { markReady = resolve; });
  let settled: ((state: CanvasSyncState) => void) | undefined;
  type BeforeWrite = (revision: string, positions: CanvasPositions) => void;
  let beforeWrite: BeforeWrite | undefined;
  const view = createCanvasSync({
    read: () => api.read(root, 'child', first, active),
    write: async (revision, positions) => {
      beforeWrite?.(revision, positions);
      return api.move(root, 'child', first, revision, positions, active);
    },
  }).connect(next => {
    if (!next.loading && next.canvas) markReady();
    if (state.saving && !next.saving) settled?.(next);
    state = next;
  });
  await ready;
  return {
    move(positions: CanvasPositions, intercept?: BeforeWrite) {
      const done = new Promise<CanvasSyncState>(resolve => { settled = resolve; });
      beforeWrite = intercept;
      assert.equal(view.startDrag(), true);
      view.finishDrag(positions);
      return done;
    },
  };
}

test('task module merges local positions into the latest diagram without dropping Pi edits', async t => {
  const { root, directory, file, api, read, create, moveNodes } = await fixture(t);
  assert.equal(await read(), null);
  const created = await create();
  const untouched = await api.create(root, 'child', second, false, active);
  assert.deepEqual(untouched.diagram, emptyCanvas);
  const secondFile = join(directory, second);
  const secondBytes = await readFile(secondFile);
  assert.equal(await readFile(file, 'utf8'), canonical(created.diagram));
  const position = { x: 415, y: 120 };
  const moved = await moveNodes(created.revision, { [apiId]: position });
  assert.deepEqual(moved.diagram, { ...created.diagram, layout: { ...created.diagram.layout, [apiId]: position } });
  const client = await canvasClient(root, api);
  const previous = load(file);
  const edited = move(addLinked(previous.diagram, relation), { [webId]: { x: 20, y: 30 } });
  edited.nodes = edited.nodes.map(node => node.id === apiId ? { ...node, props: { name: 'Renamed API', retired: false } } : node);
  edited.edges = edited.edges.map(edge => edge.id === 'web-to-api' ? { ...edge, props: { description: 'Updated by Pi' } } : edge);
  save(file, previous, edited);
  const afterPi = await readFile(file);
  await assert.rejects(create(), /changed on disk/);
  assert.deepEqual(await readFile(file), afterPi);

  const draft = { [apiId]: { x: 425, y: 230 } };
  const saved = await client.move(draft);
  const reopened = await read();
  assert.ok(reopened);
  assert.deepEqual(saved.canvas, reopened);
  assert.equal(saved.saveError, undefined);
  assert.equal(canonical(reopened.diagram), canonical(move(edited, draft)));
  assert.ok(reopened.diagram.layout[dbId].x > position.x + card.width);
  assert.equal(reopened.diagram.layout[dbId].y, position.y, 'Save does not lay out the newly added branch again');

  const identical = { [apiId]: { x: 440, y: 270 } };
  const noncanonical = JSON.stringify(move(reopened.diagram, identical));
  await writeFile(file, noncanonical);
  const converged = await client.move(identical);
  assert.equal(converged.saveError, undefined, 'An identical remote move is not a conflict');
  assert.equal(await readFile(file, 'utf8'), noncanonical, 'A merged no-op does not rewrite bytes');
  assert.deepEqual(await readFile(secondFile), secondBytes, 'Pi edits and merged saves do not touch the second file');
});

test('a write after the merge read fails the revision check and keeps the previous canvas', async t => {
  const { root, file, api, create } = await fixture(t);
  const base = await create();
  const client = await canvasClient(root, api);
  const initial = load(file);
  const remote = save(file, initial, addLinked(initial.diagram, relation));
  const secondEdit = move(remote.diagram, { [dbId]: { x: 700, y: 120 } });
  const draft = { [apiId]: { x: 1, y: 2 } };
  let attempts = 0;
  const result = await client.move(draft, (revision, positions) => {
    assert.equal(++attempts, 1, 'Do not silently retry a stale write');
    assert.equal(revision, remote.etag, 'Use the exact revision the patch was merged against');
    assert.deepEqual(positions, draft);
    save(file, remote, secondEdit);
  });
  assert.equal(attempts, 1);
  assert.deepEqual(result.canvas, { ...base, diagram: move(base.diagram, draft) }, 'Keep the local draft on a failed save');
  assert.equal(result.unsaved, true);
  assert.match(String(result.saveError), /changed on disk/);
  assert.equal(await readFile(file, 'utf8'), canonical(secondEdit));
});

test('task bridge rejects stale scope, invalid patches, a writer lock and deleted files', async t => {
  const { root, file, api, read, create, moveNodes } = await fixture(t);
  await assert.rejects(create(() => { throw new Error('Workspace switched'); }), /Workspace switched/);
  const current = await create();
  const before = await readFile(file);
  await assert.rejects(moveNodes(current.revision, { missing: { x: 1, y: 1 } }), /Unknown node ID/);
  await assert.rejects(moveNodes(current.revision, { [apiId]: { x: 1, y: 2, label: 'Changed' } }), /exactly/);
  await assert.rejects(moveNodes(current.revision, { [apiId]: { x: 1e15, y: 0 } }), /x and y/);
  assert.deepEqual(await readFile(file), before);
  await writeFile(`${file}.lock`, 'busy');
  await assert.rejects(moveNodes(current.revision, {}), /write is in progress/);
  assert.equal(await readFile(`${file}.lock`, 'utf8'), 'busy');
  const independent = await api.create(root, 'child', second, true, active);
  const moved = await api.move(root, 'child', second, independent.revision, { [apiId]: { x: 200, y: 300 } }, active);
  assert.deepEqual(moved.diagram.layout[apiId], { x: 200, y: 300 });
  assert.deepEqual(await readFile(file), before);
  await rm(`${file}.lock`);
  await rm(file);
  await assert.rejects(moveNodes(current.revision, {}), /changed on disk/);
  assert.equal(await read(), null);
});

test('task and diagram path cannot escape the active task scope through links or catalog claims', async t => {
  const { root, directory, file, task, api, read, create } = await fixture(t);
  await assert.rejects(read('../child'), /Invalid task ID/);
  await assert.rejects(read('not-child'), /does not have a writable canvas/);
  const outside = join(root, 'outside');
  await mkdir(outside);
  const other = join(outside, first);
  await writeFile(other, 'Outside the task');
  task.directory = outside;
  await assert.rejects(create(), /inside the active workspace/);
  task.directory = join(root, 'tasks', 'child');
  await symlink(outside, task.directory, 'dir');
  await assert.rejects(create(), /inside the active workspace/);
  task.directory = directory;
  task.archived = true;
  await assert.rejects(create(), /does not have a writable canvas/);
  task.archived = false;
  await symlink(other, file);
  await assert.rejects(read(), /symbolic link/);
  await assert.rejects(create(), /symbolic link/);
  assert.deepEqual(await api.list(root, 'child', active), [], 'Symlinks are not offered in the picker');
  for (const name of ['', '../architecture.canvas.json', other, 'nested/a.canvas.json', 'nested\\a.canvas.json', '.canvas.json', 'Foo.canvas.json', 'task.md', 'a.canvas.json.lock',
    'artefacts/../a.canvas.json', '/artefacts/a.canvas.json', 'artefacts//a.canvas.json', 'artefacts/./a.canvas.json', 'artefacts/a\\b.canvas.json', 'a.canvas.json\n']) {
    await assert.rejects(api.create(root, 'child', name, true, active), /lowercase letters/);
    await assert.rejects(api.read(root, 'child', name, active), /lowercase letters/);
  }
  assert.equal(await readFile(other, 'utf8'), 'Outside the task');
});

test('malformed, oversized and non-regular canvas files are not replaced with the example', async t => {
  const { file, read, create } = await fixture(t);
  await writeFile(file, 'unfinished {');
  await assert.rejects(create(), SyntaxError);
  assert.equal(await readFile(file, 'utf8'), 'unfinished {');
  await writeFile(file, Buffer.alloc(512 * 1024 + 1));
  await assert.rejects(read(), /512 KiB/);
  await rm(file);
  await mkdir(file);
  await assert.rejects(read(), /regular file/);
});

test('nested canvases keep their own revisions and positions without replacing a root document with the same basename', async t => {
  const { root, directory, file, api, create } = await fixture(t);
  const original = await create();
  const nested = `artefacts/Design notes/Iteration 1/${first}`;
  const readNested = () => api.read(root, 'child', nested, active);
  assert.equal(await readNested(), null);
  const nestedCanvas = await api.create(root, 'child', nested, true, active);
  assert.deepEqual(await api.list(root, 'child', active), [first, nested]);
  await assert.rejects(api.create(root, 'child', nested, false, active), /changed on disk/);
  const position = { x: -40, y: 120 };
  const updated = await api.move(root, 'child', nested, nestedCanvas.revision, { [apiId]: position }, active);
  assert.deepEqual(updated.diagram.layout[apiId], position);
  assert.deepEqual(await readNested(), updated);
  assert.equal(load(file).etag, original.revision);
  await assert.rejects(api.move(root, 'child', nested, nestedCanvas.revision, { [apiId]: { x: 0, y: 0 } }, active), /changed on disk/);
  const afterEdit = await api.edit(root, 'child', nested, updated.revision,
    { ...canvasNodeEdit(updated.diagram.nodes.find(({ id }) => id === apiId)!), name: 'Updated artifact' }, active);
  assert.deepEqual(afterEdit.diagram.layout[apiId], position);
  await rm(join(directory, 'artefacts/Design notes'), { recursive: true });
  assert.equal(await readNested(), null);
  assert.deepEqual(await api.list(root, 'child', active), [first]);
});

test('artifact listing and creation do not follow directory or file links', async t => {
  const { root, directory, file, api, create } = await fixture(t);
  await create();
  const outside = join(root, 'outside');
  await mkdir(outside);
  await writeFile(join(outside, first), await readFile(file));
  await symlink(outside, join(directory, 'artefacts'));
  const linkedRoot = `artefacts/${first}`;
  await assert.rejects(api.read(root, 'child', linkedRoot, active), /symbolic links/);
  assert.deepEqual(await api.list(root, 'child', active), [first]);
  await rm(join(directory, 'artefacts'));
  await mkdir(join(directory, 'artefacts'));
  await symlink(outside, join(directory, 'artefacts/linked'));
  await symlink(file, join(directory, `artefacts/${first}`));
  await assert.rejects(api.read(root, 'child', linkedRoot, active), /symbolic link/);
  await assert.rejects(api.create(root, 'child', 'artefacts/linked/new.canvas.json', false, active), /symbolic links/);
  assert.deepEqual(await api.list(root, 'child', active), [first]);
  await assert.rejects(readFile(join(outside, 'new.canvas.json')), { code: 'ENOENT' });
});

test('lists named direct regular files without reading or rewriting them', async t => {
  const { root, directory, file, api, read } = await fixture(t);
  const original = ' {} ';
  await writeFile(file, original);
  await api.create(root, 'child', second, false, active);
  await writeFile(join(directory, 'other.json'), 'Unrelated');
  await writeFile(join(directory, 'casefold.CANVAS.JSON'), canonical(emptyCanvas));
  await writeFile(`${file}.lock`, 'busy');
  await mkdir(join(directory, 'ignored.canvas.json'));
  await writeFile(join(directory, 'ignored.canvas.json', 'nested.canvas.json'), 'Nested');
  assert.deepEqual(await api.list(root, 'child', active), [first, second]);
  await assert.rejects(read(), /requires exactly/);
  assert.equal(await readFile(file, 'utf8'), original);
  const casefold = await api.read(root, 'child', 'casefold.canvas.json', active).catch(error => {
    assert.match(String(error), /on-disk spelling/);
    return null;
  });
  assert.equal(casefold, null, 'A differently spelled file cannot be opened through a case-folded path');
});
