import assert from 'node:assert/strict';
import test from 'node:test';
import { childTitle, resumableTasks, taskTree } from './task-tree';
import { screenTabKey } from '../../shared/screen-tabs';

const task = (id: string, parent?: string) => ({ id, parent, title: id, archived: false, tags: [], error: null });
const tasks = [task('other'), task('root'), task('a', 'root'), task('b', 'root'), task('leaf', 'b')];
test('resume lists one latest session per task in tree order, including descendants of tasks without a session', () => {
  const catalog = new Map([...tasks, { ...task('old', 'root'), archived: true }, task('loop', 'loop')].map(t => [t.id, t]));
  const rows = ['leaf', 'other', 'root', 'a', 'root', 'old', 'loop'].map((taskId, i) =>
    ({ taskId, title: 'Review', href: `workspace://pi/conversation/${i}`, updatedAt: 10 - i }));
  const list = (id: string) => resumableTasks(catalog, id, [...rows].reverse()).map(({ task, session, depth }) => [task.id, session.href, depth]);
  assert.deepEqual(list('root'), [['root', rows[2].href, 0], ['a', rows[3].href, 1], ['leaf', rows[0].href, 2]]);
  assert.deepEqual(list('b'), [['leaf', rows[0].href, 1]]);
  assert.deepEqual(list('loop'), [['loop', rows[6].href, 0]]);
});

const times = new Map([['leaf', 5], ['other', 3], ['a', 1]]);

test('newest prompt promotes each ancestor, pins win at each level, and tab colors stay local', () => {
  const key = screenTabKey({ kind: 'task', id: 'leaf' });
  const tree = (pins: string[]) => taskTree(tasks, [], new Set(pins), times, new Map(), { [key]: 'sky' }).roots;
  const [root] = tree([]);
  assert.equal(root.task.id, 'root');
  assert.equal(root.descendants, 3);
  assert.equal(root.color, undefined);
  assert.equal(root.children[0].children[0].color, 'sky');
  assert.equal(tree(['other'])[0].task.id, 'other');
  assert.equal(tree(['a'])[0].children[0].task.id, 'a');
  assert.equal(tree(['a'])[0].branchPinned, true);
});

test('completed work stays visible for active descendants, working agents and pins', () => {
  const done = (id: string) => ({ ...task(id), tags: ['status:Done'] });
  const items = [done('root'), task('child', 'root'), done('working'), done('hidden'), done('pinned')];
  const key = screenTabKey({ kind: 'task', id: 'working' });
  const activity = new Map([[key, [{ context: { kind: 'task', id: 'working' }, session: { kind: 'pi-session', key: 'pi' },
    address: 't1', activity: { state: 'working', question: false } } as const]]]);
  const tree = (all: boolean) => taskTree(items, [], new Set(['pinned']), times, activity, {}, all).roots.map(n => n.task.id);
  assert.deepEqual(tree(false), ['pinned', 'root', 'working']);
  assert.deepEqual(tree(true), ['pinned', 'root', 'working', 'hidden']);
});

test('group filters count each root once and keep the path to nested questions', () => {
  const key = screenTabKey({ kind: 'task', id: 'leaf' });
  const activity = new Map([[key, [{ context: { kind: 'task', id: 'leaf' }, session: { kind: 'pi-session', key: 'pi' },
    address: 't1', activity: { state: 'blocked', question: true } } as const]]]);
  const tree = taskTree(tasks, [], new Set(['leaf', 'b']), times, activity, {}, false, 'Waiting');
  assert.equal(tree.groups.All.length, 2);
  assert.equal(tree.groups.Pinned.length, 1);
  assert.equal(tree.groups.Working.length, 0);
  assert.deepEqual(tree.roots.map(n => n.task.id), ['root']);
  assert.deepEqual(tree.branches, ['root', 'b']);
  assert.equal(tree.matches.some(task => task.id === 'other'), false);
  assert.equal(childTitle('Service — Tests', 'Service — Coverage'), 'Coverage');
  assert.equal(childTitle('Service — Tests', 'Service API — Coverage'), 'Service API — Coverage');
});

test('search retains ancestry but only counts actual matches; missing parents and cycles remain accessible', () => {
  const { roots, matches } = taskTree(tasks, ['leaf'], new Set(), times, new Map(), {});
  assert.deepEqual(matches.map(t => t.id), ['leaf']);
  assert.equal(roots[0].task.id, 'root');
  assert.equal(roots[0].descendants, 2);
  const broken = [task('x', 'y'), task('y', 'x'), task('z', 'missing')];
  assert.equal(taskTree(broken, [], new Set(), times, new Map(), {}).roots.length, 3);
});
