import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveTaskGroup } from '../lib/task-group.js';
import { parseTaskMeta } from '../lib/task-meta.js';
import { renderTaskBriefing } from '../lib/briefing.js';

const resolve = (group, data = {}) => resolveTaskGroup({ group, data });

test('groups by a literal name independently of Jira and by any top-level scalar field', () => {
  assert.deepEqual(resolve(' Publishing ', { epic: 'unrelated' }), { id: 'Publishing', label: 'Publishing', field: null });
  assert.deepEqual(resolve('$project', { project: ' Publishing ' }), { id: 'Publishing', label: 'Publishing', field: 'project' });
  assert.deepEqual(resolve('$priority', { priority: 0 }), { id: '0', label: '0', field: 'priority' });
  assert.deepEqual(resolve('$enabled', { enabled: false }), { id: 'false', label: 'false', field: 'enabled' });
  assert.deepEqual(resolve('$project-name', { 'project-name': 'Publishing' }), { id: 'Publishing', label: 'Publishing', field: 'project-name' });
});

test('known epic metadata supplies the label while the field value remains the identity', () => {
  const first = resolve('$epic', { epic: 'https://example.com/EPIC-1', epic_title: ' Shared name ' });
  const second = resolve('$epic', { epic: 'https://example.com/EPIC-2', epic_title: 'Shared name' });
  assert.equal(first.label, second.label);
  assert.notEqual(first.id, second.id);
  assert.equal(first.field, 'epic');
  assert.equal(resolve('$epic', { epic: first.id }).label, first.id);
  assert.equal(resolve('$project', { project: 'Publishing', project_title: 'Ignored title' }).label, 'Publishing');
});

test('absent groups and missing or empty referenced fields leave the task ungrouped', () => {
  for (const group of [null, undefined, '', ' ']) assert.equal(resolve(group, { epic: 'https://example.com/EPIC-1' }), null);
  for (const value of [null, undefined, '', ' ']) assert.equal(resolve('$project', { project: value }), null);
  assert.equal(resolve('$unknown'), null);
  assert.equal(resolve('$constructor'), null);
});

test('references resolve paths without interpolation or recursion', () => {
  assert.equal(resolve('$project', { project: '$epic', epic: 'unused' }).id, '$epic');
  assert.equal(resolve('Project $project', { project: 'unused' }).id, 'Project $project');
  assert.equal(resolve('$project.name', { project: { name: 'nested' } }).id, 'nested');
});

test('invalid group definitions and non-scalar field values fail explicitly', () => {
  for (const group of [[], {}, true, 42, '$', '$group']) assert.throws(() => resolve(group), /Invalid group/);
  for (const value of [[], {}, Infinity, NaN]) assert.throws(() => resolve('$project', { project: value }), /Invalid group/);
});

test('generated briefings persist the group expression and readers resolve it from current fields', () => {
  const content = renderTaskBriefing('sample', { group: '$epic', epic: 'https://example.com/EPIC-1', epicTitle: 'Publishing' });
  const meta = parseTaskMeta('sample', content);
  assert.equal(meta.group, '$epic');
  assert.equal(meta.data.group, '$epic');
  assert.deepEqual(resolveTaskGroup(meta), { id: 'https://example.com/EPIC-1', label: 'Publishing', field: 'epic' });
  assert.equal(parseTaskMeta('sample', renderTaskBriefing('sample', { epic: 'https://example.com/EPIC-1' })).group, null);
});


test('resolves nested Jira epic with its title', () => {
  assert.deepEqual(resolve('$jira.epic', { jira: { url: 'https://example.com/ISSUE-1', epic: 'https://example.com/EPIC-1', epic_title: 'Publishing' } }),
    { id: 'https://example.com/EPIC-1', label: 'Publishing', field: 'jira.epic' });
});


test('resolves Jira initiative with its title', () => {
  assert.deepEqual(resolve('$jira.initiative', { jira: { initiative: 'https://example.com/INIT-1', initiative_title: 'Initiative' } }), { id: 'https://example.com/INIT-1', label: 'Initiative', field: 'jira.initiative' });
});
