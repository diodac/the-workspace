import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { compileTagColorRules, matchTagColor } from '../shared/tag-colors';
import { readWorkspaceSettings, workspaceSettingsPath } from './workspace-settings';

test('a workspace without settings gets default tag styles and app preferences without a file write', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ws-defaults-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { tagRules, piScrollSensitivity, markdownTextWidthCh } = await readWorkspaceSettings(root);
  assert.equal(piScrollSensitivity, 6);
  assert.equal(markdownTextWidthCh, 80);
  const compiled = compileTagColorRules(tagRules);
  assert.equal(tagRules.length, 6);
  const inReview = matchTagColor('status:In Review', compiled);
  const done = matchTagColor('status:Done', compiled);
  assert.ok(inReview && 'preset' in inReview && inReview.preset === 'warning');
  assert.ok(done && 'preset' in done && done.preset === 'success');
  assert.equal(matchTagColor('goal', compiled)?.icon, 'trophy');
  await assert.rejects(readFile(workspaceSettingsPath(root)), { code: 'ENOENT' });
});

test('local settings can override or disable defaults without being rewritten', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ws-overrides-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = workspaceSettingsPath(root);
  await mkdir(join(root, '.the-workspace'));
  const inherited = await readWorkspaceSettings(root);
  await writeFile(file, '{"version":1,"app":{"markdownTextWidthCh":110}}');
  assert.deepEqual(await readWorkspaceSettings(root), { ...inherited, markdownTextWidthCh: 110 });
  const custom = '{"version":1,"tagSettings":[],"app":{"piScrollSensitivity":3}}\n';
  await writeFile(file, custom);
  assert.deepEqual(await readWorkspaceSettings(root), { tagRules: [], piScrollSensitivity: 3, markdownTextWidthCh: 80 });
  assert.equal(await readFile(file, 'utf8'), custom);
  const tagColors = [{ pattern: '^sample$', preset: 'pink' }];
  await writeFile(file, JSON.stringify({ version: 1, tagColors }));
  assert.deepEqual((await readWorkspaceSettings(root)).tagRules, tagColors);
});

test('MCP App display rules are read only from the desktop settings', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ws-mcp-display-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '.the-workspace'));
  const save = (settings: object) => writeFile(workspaceSettingsPath(root), JSON.stringify({ version: 1, ...settings }));
  await save({ mcp: { ignoredApps: ['demo/metrics'] } });
  assert.equal((await readWorkspaceSettings(root)).mcpApps, undefined);
  const mcpApps = { ignoredApps: ['demo/metrics'], deferredApps: ['demo/execute'] };
  await save({ app: { mcpApps } });
  assert.deepEqual((await readWorkspaceSettings(root)).mcpApps, mcpApps);
  await save({ app: { mcpApps: { ...mcpApps, deferredApps: ['missing-server'] } } });
  const malformed = await readWorkspaceSettings(root);
  assert.deepEqual(malformed.mcpApps, { ignoredApps: ['demo/metrics'], deferredApps: [] });
  assert.match(malformed.appErrors?.[0] ?? '', /app\.mcpApps\.deferredApps/);
});

test('workspace app preferences validate independently of tag rules', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ws-settings-'));
  const save = (value: unknown) => writeFile(workspaceSettingsPath(root), JSON.stringify(value));
  try {
    await mkdir(join(root, '.the-workspace'));
    await save({ version: 1, tagSettings: 'invalid', app: { piScrollSensitivity: 2.5, markdownTextWidthCh: 110 } });
    const invalidTags = await readWorkspaceSettings(root);
    assert.equal(invalidTags.piScrollSensitivity, 2.5);
    assert.equal(invalidTags.markdownTextWidthCh, 110);
    assert.match(invalidTags.tagError ?? '', /Tag styles must be an array/);

    const rule = { pattern: '^frontend$', preset: 'blue' };
    await save({ version: 1, tagSettings: [rule], app: { piScrollSensitivity: '4', markdownTextWidthCh: 2 } });
    const invalidSensitivity = await readWorkspaceSettings(root);
    assert.deepEqual(invalidSensitivity.tagRules, [rule]);
    assert.equal(invalidSensitivity.piScrollSensitivity, undefined);
    assert.equal(invalidSensitivity.markdownTextWidthCh, undefined);
    assert.match(invalidSensitivity.appErrors?.join(' ') ?? '', /piScrollSensitivity.*markdownTextWidthCh/);

    await save({ version: 1, tagSettings: [rule], app: { markdownTextWidthCh: 110, agentDelegationPresets: [{ taskType: 'review', model: 'not-qualified' }] } });
    const invalidPresets = await readWorkspaceSettings(root);
    assert.deepEqual(invalidPresets.tagRules, [rule]);
    assert.equal(invalidPresets.markdownTextWidthCh, 110);
    assert.match(invalidPresets.appErrors?.[0] ?? '', /agentDelegationPresets\[0\]\.model/);
    await save({ version: 1, app: { agentDelegationPresets: [{ taskType: 'review', model: 'fixture/reviewer', thinking: 'high' }] } });
    assert.equal((await readWorkspaceSettings(root)).appErrors, undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
