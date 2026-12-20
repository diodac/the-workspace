import assert from 'node:assert/strict';
import { test } from 'node:test';
import { queryOpenAgents, type OpenAgent } from './pi-agents';

const caller: OpenAgent = { context: { kind: 'task', id: 'my-task' }, coreId: 'core', address: 't1', title: 'Lead',
  session: { kind: 'pi-session', key: 'secret-key' }, activity: { state: 'idle', question: false } };
const child: OpenAgent = { ...caller, address: 't2', title: 'Przegląd RTG', parent: caller.address,
  session: { kind: 'subagent', id: 'secret-child' }, activity: { state: 'done', question: true, completionId: 'secret-turn' } };
const peer: OpenAgent = { ...caller, context: { kind: 'task', id: 'another-task' }, address: 't3', title: 'Other' };
const agents = [caller, child, peer];

test('agent lookup scopes and minimizes results, with contact targets only on explicit info', () => {
  const list = queryOpenAgents(caller, [...agents, { ...peer, context: caller.context, coreId: 'other' },
    { ...peer, context: caller.context, activity: { state: 'exited', question: false } }], { action: 'search', query: 'rtg PRZEGLĄD' });
  assert.ok('agents' in list);
  assert.equal(list.total, 1);
  assert.equal(list.agents[0].relation, 'child');
  assert.equal(list.agents[0].question, true);
  assert.doesNotMatch(JSON.stringify(list), /secret|workspace:|another-task/);
  const request = { action: 'info', id: list.agents[0].id };
  const info = queryOpenAgents(caller, agents, request);
  assert.ok('messageTarget' in info);
  assert.equal(info.messageTarget, 'secret-child');
  assert.equal(info.peerTarget, undefined);
  assert.throws(() => queryOpenAgents(caller, [caller], request));
  const all = queryOpenAgents(caller, agents, { action: 'list', scope: 'workspace' });
  assert.ok('agents' in all && all.total === 2);
  const lookup = { action: 'info', id: all.agents[1].id };
  assert.throws(() => queryOpenAgents(caller, agents, lookup));
  assert.throws(() => queryOpenAgents(child, agents, { ...lookup, scope: 'workspace' }));
  const other = queryOpenAgents(caller, agents, { ...lookup, scope: 'workspace' });
  assert.ok('peerTarget' in other && other.peerTarget === 'workspace://pi/live/core/t3');
});

test('agent lookup limits pages and rejects malformed queries', () => {
  const many = Array.from({ length: 104 }, (_, i) => ({ ...child, address: `t${i + 2}` }));
  const page = queryOpenAgents(caller, many, { action: 'list' });
  assert.ok(page.agents?.length === 30 && page.nextOffset === 30);
  const search = { action: 'search', query: 'rtg' };
  const found = queryOpenAgents(caller, many, search);
  assert.ok(found.agents?.length === 10 && found.nextOffset === 10);
  const single = queryOpenAgents(caller, many, { ...search, limit: 1, offset: found.nextOffset });
  assert.ok(single.agents?.length === 1 && single.nextOffset === 11);
  assert.equal(single.agents[0].id, page.agents[10].id);
  const large = queryOpenAgents(caller, many, { action: 'list', limit: 100 });
  assert.ok(large.agents?.length === 100 && large.nextOffset === 100);
  const last = queryOpenAgents(caller, many, { action: 'list', offset: large.nextOffset });
  assert.ok(last.agents?.length === 4 && last.nextOffset === undefined);
  for (const limit of [0, -1, 101, 2.5, '30', null]) {
    assert.throws(() => queryOpenAgents(caller, many, { ...search, limit }));
  }
  for (const input of [null, {}, { action: 'search', query: ' ' }, { action: 'list', offset: -1 }, { action: 'info' }]) {
    assert.throws(() => queryOpenAgents(caller, many, input));
  }
});
