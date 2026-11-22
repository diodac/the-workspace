import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readWorkspaceSettings, workspaceSettingsPath } from './workspace-settings';

test('workspace settings default Pi scroll sensitivity and validate it independently of tag rules', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ws-settings-'));
  const save = (value: unknown) => writeFile(workspaceSettingsPath(root), JSON.stringify(value));
  try {
    assert.deepEqual(await readWorkspaceSettings(root), { tagRules: [], piScrollSensitivity: 4, markdownTextWidthCh: 80 });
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
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
