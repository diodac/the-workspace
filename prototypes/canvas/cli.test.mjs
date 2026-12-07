import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { canonical } from '../../src/shared/canvas.mts';

const apiId = '01a23c3b-348c-7b46-9400-e2397f738716';
const webId = '01a23c3b-348c-7996-9611-9fe7ab5b8b0a';

const cli = fileURLToPath(new URL('./canvas.mjs', import.meta.url));
const sample = readFileSync(new URL('./example.canvas.json', import.meta.url), 'utf8');
const addDb = readFileSync(new URL('./add-db.json', import.meta.url), 'utf8');
const addition = { id: 'api-to-web', from: apiId, to: webId, label: 'NOTIFIES', description: 'Powiadamia o zmianach' };

function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'canvas-cli-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'test.canvas.json');
  const diagram = JSON.parse(sample);
  diagram.layout[apiId] = { x: 7, y: 765 };
  diagram.edges[0].props.data = { tags: ['second', 'first'], meta: { active: true } };
  diagram.edges.push({ ...structuredClone(diagram.edges[0]), id: 'web-to-api-alt' });
  const original = JSON.stringify(diagram) + '\r\n';
  writeFileSync(file, original);
  return { file, diagram, original, bytes: () => readFileSync(file, 'utf8') };
}

function run(command, file, ...args) {
  return runIn(dirname(file), basename(file), command, ...args);
}

function runIn(dir, name, command, ...args) {
  const result = spawnSync(process.execPath, [cli, command, dir, name, ...args], { encoding: 'utf8', timeout: 5000 });
  if (result.error) throw result.error;
  return result;
}

function succeeded(result) {
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function rejected(result, message) {
  assert.equal(result.status, 1);
  assert.match(result.stderr, message);
  assert.equal(result.stdout, '');
}

const setDescription = (file, id, description) => run('set-edge-description', file, JSON.stringify({ id, description }));
const addEdge = (file, fields) => run('add-edge', file, JSON.stringify(fields));
const deleteEdge = (file, id) => run('delete-edge', file, JSON.stringify({ id }));

test('CLI sets only the description of the edge with the matching stable ID', t => {
  const { file, diagram, bytes } = fixture(t);
  const description = '  Wysyła żądanie z tokenem.  ';
  assert.equal(succeeded(setDescription(file, 'web-to-api', description)), '');
  const expected = structuredClone(diagram);
  expected.edges[0].props.description = description;
  assert.deepEqual(JSON.parse(bytes()), expected);
  assert.equal(bytes(), canonical(expected));
  assert.deepEqual(JSON.parse(succeeded(run('read', file))), { nodes: expected.nodes, edges: expected.edges });
});

test('CLI patches or resets one item style and rejects invalid or locked writes', t => {
  const { file, diagram, bytes } = fixture(t);
  const set = (target, id, style) => run('set-style', file, JSON.stringify({ target, id, style }));
  for (const [target, group] of [['node', 'nodes'], ['edge', 'edges']]) {
    const id = diagram[group][0].id;
    succeeded(set(target, id, { fill: 'green', width: 2 }));
    succeeded(set(target, id, { stroke: 'blue' }));
    const expected = structuredClone(diagram);
    expected[group][0].style = { fill: 'green', stroke: 'blue', width: 2 };
    assert.deepEqual(JSON.parse(bytes()), expected);
    succeeded(set(target, id, {}));
    assert.deepEqual(JSON.parse(bytes()), diagram);
  }
  const before = bytes();
  rejected(set('node', apiId, { fill: '#fff' }), /Invalid canvas style/);
  rejected(set('node', apiId, { width: 3 }), /Invalid canvas style/);
  rejected(set('edge', 'missing', {}), /Unknown edge ID/);
  writeFileSync(`${file}.lock`, 'busy');
  rejected(set('node', apiId, { width: 4 }), /write is in progress/);
  assert.equal(bytes(), before);
});

test('CLI adds only one edge between existing nodes in canonical order', t => {
  const { file, diagram, bytes } = fixture(t);
  assert.equal(succeeded(addEdge(file, addition)), '');
  const { description, ...fields } = addition;
  const expected = { ...diagram, edges: [{ ...fields, props: { description } }, ...diagram.edges] };
  assert.deepEqual(JSON.parse(bytes()), expected);
  assert.equal(bytes(), canonical(expected));
});

test('CLI deletes just the specified edge, preserving other edges between the same cards', t => {
  const { file, diagram, bytes } = fixture(t);
  assert.equal(succeeded(deleteEdge(file, 'web-to-api')), '');
  const expected = { ...diagram, edges: diagram.edges.filter(edge => edge.id !== 'web-to-api') };
  assert.deepEqual(JSON.parse(bytes()), expected);
  assert.equal(bytes(), canonical(expected));
  assert.deepEqual(JSON.parse(succeeded(run('read', file))), { nodes: expected.nodes, edges: expected.edges });
  rejected(deleteEdge(file, 'web-to-api'), /Unknown edge ID: web-to-api/);
  assert.equal(bytes(), canonical(expected), 'Repeating a deletion does not change the file');
});

test('CLI deletes a standalone node without changing remaining cards, edges or positions', t => {
  const { file, diagram, bytes } = fixture(t);
  const id = succeeded(run('add-node', file, '{"props":{"name":"Standalone"}}')).trim();
  assert.equal(succeeded(run('delete-node', file, JSON.stringify({ id }))), '');
  assert.deepEqual(JSON.parse(bytes()), diagram);
});

test('CLI requires explicit cascade to delete a connected node and removes only its own connections', t => {
  const { file, bytes } = fixture(t);
  const dbId = succeeded(run('add-node', file, '{"props":{"name":"DB"}}')).trim();
  succeeded(addEdge(file, { id: 'api-to-db', from: apiId, to: dbId, label: 'PERSISTS' }));
  succeeded(addEdge(file, { id: 'db-to-web', from: dbId, to: webId, label: 'REPORTS' }));
  const before = bytes();
  const original = JSON.parse(before);
  const remove = (operation) => run('delete-node', file, JSON.stringify(operation));
  rejected(remove({ id: webId }), /3 connected edges.*"cascade": true/);
  rejected(remove({ id: webId, cascade: false }), /3 connected edges/);
  rejected(remove({ id: webId, cascade: 'true' }), /cascade to be a boolean/);
  rejected(remove({ id: webId, cascade: true, extra: true }), /requires exactly/);
  rejected(remove({ id: 'Web' }), /valid node ID/);
  assert.equal(bytes(), before);

  assert.equal(succeeded(remove({ id: webId, cascade: true })), '');
  const { [webId]: omitted, ...layout } = original.layout;
  const expected = { ...original, layout, nodes: original.nodes.filter(node => node.id !== webId), edges: original.edges.filter(edge => edge.id === 'api-to-db') };
  assert.deepEqual(JSON.parse(bytes()), expected);
  rejected(remove({ id: webId, cascade: true }), /Unknown node ID/);
  assert.equal(bytes(), canonical(expected));
});

test('CLI rejects invalid relation edits without changing the file', t => {
  const { file, original } = fixture(t);
  const cases = [
    [() => setDescription(file, 'web-to-missing', 'Changed'), /Unknown edge ID: web-to-missing/],
    [() => setDescription(file, 'Web-to-api', 'Changed'), /valid edge ID/],
    [() => setDescription(file, 'web-to-api', null), /text edge description/],
    [() => run('set-edge-description', file, '{"id":"web-to-api","description":"Changed","label":"NEW"}'), /requires exactly/],
    [() => addEdge(file, { ...addition, id: 'Bad-ID' }), /valid ID/],
    [() => addEdge(file, { ...addition, from: 'missing' }), /distinct existing node IDs/],
    [() => addEdge(file, { ...addition, to: 'missing' }), /distinct existing node IDs/],
    [() => addEdge(file, { ...addition, to: addition.from }), /distinct existing node IDs/],
    [() => addEdge(file, { ...addition, id: 'web-to-api' }), /Edge ID already exists: web-to-api/],
    [() => addEdge(file, { ...addition, description: 123 }), /description must be text/],
    [() => addEdge(file, { ...addition, layout: {} }), /requires exactly/],
    [() => deleteEdge(file, 'missing'), /Unknown edge ID: missing/],
    [() => deleteEdge(file, 'Web-to-api'), /valid edge ID/],
    [() => run('delete-edge', file, '{"id":"web-to-api","from":"web"}'), /requires exactly/],
  ];
  for (const [invoke, message] of cases) {
    rejected(invoke(), message);
    assert.equal(readFileSync(file, 'utf8'), original);
  }
});

test('CLI leaves bytes and inode unchanged when the description is identical', t => {
  const { file, diagram, original, bytes } = fixture(t);
  const before = statSync(file);
  const { id, props: { description } } = diagram.edges[0];
  succeeded(setDescription(file, id, description));
  assert.equal(bytes(), original);
  assert.equal(statSync(file).ino, before.ino);
});

test('CLI relation edits respect the shared writer lock', t => {
  const { file, original, bytes } = fixture(t);
  writeFileSync(`${file}.lock`, 'busy');
  rejected(setDescription(file, 'web-to-api', 'Changed'), /write is in progress/);
  rejected(addEdge(file, addition), /write is in progress/);
  rejected(deleteEdge(file, 'web-to-api'), /write is in progress/);
  rejected(run('delete-node', file, JSON.stringify({ id: webId, cascade: true })), /write is in progress/);
  assert.equal(bytes(), original);
  assert.equal(readFileSync(`${file}.lock`, 'utf8'), 'busy');
});

test('CLI adds disconnected cards to an empty canvas and later connects them by returned ID', t => {
  const { file, bytes } = fixture(t);
  writeFileSync(file, JSON.stringify({ version: 1, nodes: [], edges: [], layout: {} }));
  const add = name => succeeded(run('add-node', file, JSON.stringify({ props: { name } }))).trim();
  const first = add('deploy-service');
  const initial = JSON.parse(bytes());
  assert.deepEqual(initial.nodes, [{ id: first, props: { name: 'deploy-service' }, labels: [] }]);
  assert.deepEqual(initial.edges, []);
  const second = add('verify');
  const next = JSON.parse(bytes());
  assert.notEqual(first, second);
  assert.deepEqual(next.layout[first], initial.layout[first]);
  assert.notDeepEqual(next.layout[first], next.layout[second]);
  assert.deepEqual(next.edges, []);
  succeeded(addEdge(file, { id: 'next', from: first, to: second, label: 'NEXT' }));
  assert.equal(JSON.parse(bytes()).edges.length, 1);
});

test('CLI still adds a linked node with the original add command', t => {
  const { file, diagram, bytes } = fixture(t);
  const dbId = succeeded(run('add', file, addDb)).trim();
  assert.match(dbId, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const { node, edge } = JSON.parse(addDb);
  const { nodes, edges, layout } = JSON.parse(bytes());
  assert.deepEqual(nodes.filter(n => n.id !== dbId), diagram.nodes);
  assert.deepEqual(nodes.find(n => n.id === dbId), { ...node, id: dbId });
  assert.deepEqual(edges, [{ ...edge, to: dbId }, ...diagram.edges]);
  const { [dbId]: db, ...unchanged } = layout;
  assert.deepEqual(unchanged, diagram.layout);
  assert.equal(db.y, diagram.layout[apiId].y);
});

test('CLI reads saved geometry separately and moves several cards in one write', t => {
  const { file, diagram, original, bytes } = fixture(t);
  const view = JSON.parse(succeeded(run('read-layout', file)));
  assert.deepEqual(view.layout, diagram.layout);
  assert.match(view.revision, /^"[0-9a-f]{64}"$/);
  assert.equal(bytes(), original);
  const positions = { [apiId]: { x: -40, y: 180 }, [webId]: { x: 120, y: -50 } };
  assert.equal(succeeded(run('move-nodes', file, JSON.stringify({ revision: view.revision, positions }))), '');
  const next = JSON.parse(succeeded(run('read-layout', file)));
  assert.deepEqual(next.layout, positions);
  assert.notEqual(next.revision, view.revision);
  assert.deepEqual(JSON.parse(bytes()), { ...diagram, layout: positions });
});

test('CLI rejects stale or invalid moves and preserves unrelated positions and bytes', t => {
  const { file, original, bytes } = fixture(t);
  const { revision, layout } = JSON.parse(succeeded(run('read-layout', file)));
  const update = (positions, at = revision) => run('move-nodes', file, JSON.stringify({ revision: at, positions }));
  const before = statSync(file);
  succeeded(update({ [apiId]: layout[apiId] }));
  assert.equal(bytes(), original);
  assert.equal(statSync(file).ino, before.ino);
  const patch = { [apiId]: { x: 0, y: 85 } };
  rejected(run('move-nodes', file, JSON.stringify({ positions: patch })), /requires a revision/);
  rejected(update({ ...patch, invalid: { x: 4, y: 4 } }), /Unknown node ID/);
  rejected(update({ ...patch, [webId]: { x: 1.5, y: 10 } }), /requires integer/);
  writeFileSync(`${file}.lock`, 'busy');
  rejected(update(patch), /write is in progress/);
  assert.equal(bytes(), original);
  rmSync(`${file}.lock`);
  succeeded(setDescription(file, 'web-to-api', 'Concurrent edit'));
  const changed = bytes();
  rejected(update(patch), /canvas changed on disk/);
  assert.equal(bytes(), changed);
  const latest = JSON.parse(succeeded(run('read-layout', file)));
  succeeded(update(patch, latest.revision));
  const expected = JSON.parse(changed);
  expected.layout[apiId] = patch[apiId];
  assert.deepEqual(JSON.parse(bytes()), expected);
});

test('CLI targets exactly one document and rejects file and directory symlinks and traversal', t => {
  const { file, original, bytes } = fixture(t);
  const dir = dirname(file);
  const second = join(dir, 'second.canvas.json');
  writeFileSync(second, original);
  writeFileSync(`${file}.lock`, 'busy');
  succeeded(setDescription(second, 'web-to-api', 'Only the second file is changed'));
  assert.equal(bytes(), original);
  assert.match(readFileSync(second, 'utf8'), /Only the second file is changed/);
  for (const name of ['../test.canvas.json', file, 'note.json', 'nested/test.canvas.json']) {
    rejected(runIn(dir, name, 'read'), /lowercase letters/);
  }
  const linked = join(dir, 'linked.canvas.json');
  symlinkSync(second, linked);
  rejected(run('read', linked), /symbolic link/);
  rejected(setDescription(linked, 'web-to-api', 'No write'), /symbolic link/);
  const directoryLink = join(dir, 'directory-link');
  symlinkSync(dir, directoryLink, 'dir');
  rejected(runIn(directoryLink, basename(second), 'read'), /without symbolic links/);
});
