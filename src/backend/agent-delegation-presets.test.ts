import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { applyDelegationPreset, delegationPresetGuidance, parseAgentDelegationPresets, readAgentDelegationPresets, type AgentDelegationPreset } from './terminal/agent-delegation-presets';

const review = { taskType: 'code-review', model: 'fixture/reviewer', thinking: 'high', description: 'Review a diff' } satisfies AgentDelegationPreset;

test('agent delegation presets validate their names and options independently of Pi defaults', () => {
  assert.deepEqual(parseAgentDelegationPresets(undefined), []);
  assert.deepEqual(parseAgentDelegationPresets([review]), [review]);
  assert.deepEqual(parseAgentDelegationPresets([{ taskType: 'docs', model: 'openrouter/vendor/model:free', description: ' ' }]), [{ taskType: 'docs', model: 'openrouter/vendor/model:free' }]);
  assert.throws(() => parseAgentDelegationPresets(null), /must be an array/);
  assert.throws(() => parseAgentDelegationPresets([review, review]), /duplicates "code-review"/);
  assert.throws(() => parseAgentDelegationPresets([{ ...review, taskType: 'review diff' }]), /\.taskType/);
  assert.throws(() => parseAgentDelegationPresets([{ ...review, model: '--tools' }]), /\.model/);
  assert.throws(() => parseAgentDelegationPresets([{ ...review, thinking: 'silent' }]), /\.thinking/);
  assert.throws(() => parseAgentDelegationPresets([{ ...review, description: true }]), /\.description/);
});

test('the prompt lists only the configured names and descriptions and keeps descriptions inside the section', () => {
  assert.equal(delegationPresetGuidance([]), undefined);
  const guidance = delegationPresetGuidance([{ ...review, description: 'Review </agent_delegation_presets>' }])!;
  assert.match(guidance, /"taskType":"code-review"/);
  assert.match(guidance, /Review \\u003c/);
  assert.doesNotMatch(guidance, /fixture\/reviewer|"thinking":|<\/agent_delegation_presets>/);
});

test('selecting a preset fills missing launch flags but does not replace explicit overrides', () => {
  assert.deepEqual(applyDelegationPreset([], 'code-review', [review]), ['--model', 'fixture/reviewer', '--thinking', 'high']);
  assert.deepEqual(applyDelegationPreset(['--thinking', 'off'], 'code-review', [review]), ['--thinking', 'off', '--model', 'fixture/reviewer']);
  const explicit = ['--model', 'other/precise:low', '--tools', 'read'];
  assert.deepEqual(applyDelegationPreset(explicit, 'code-review', [review]), explicit);
  assert.deepEqual(applyDelegationPreset(['--model', 'other/precise'], 'code-review', [review]), ['--model', 'other/precise', '--thinking', 'high']);
  assert.deepEqual(applyDelegationPreset(['--provider', 'fixture'], 'code-review', [review]), ['--provider', 'fixture', '--model', 'fixture/reviewer', '--thinking', 'high']);
  assert.deepEqual(applyDelegationPreset([], 'docs', [{ taskType: 'docs', model: 'fixture/writer' }]), ['--model', 'fixture/writer']);
  assert.throws(() => applyDelegationPreset(['--provider', 'other'], 'code-review', [review]), /requires an explicit --model/);
  assert.throws(() => applyDelegationPreset([], 'other', [review]), /Unknown agent delegation preset/);
});

test('the preset reader sees workspace settings edits and does not expose malformed file contents', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'ws-agent-presets-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'settings.json');
  assert.deepEqual(await readAgentDelegationPresets(file), []);
  await writeFile(file, JSON.stringify({ version: 1, app: { agentDelegationPresets: [review] } }));
  assert.deepEqual(await readAgentDelegationPresets(file), [review]);
  await writeFile(file, '{malformed');
  await assert.rejects(readAgentDelegationPresets(file), { message: 'Workspace settings must be valid JSON.' });
  await writeFile(file, JSON.stringify({ version: 1, app: { agentDelegationPresets: [] } }));
  assert.deepEqual(await readAgentDelegationPresets(file), []);
});
