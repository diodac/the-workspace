import './scratch.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { workDir, scratchDir } from './scratch.mjs';
import { listWorkspaces, readWorkspace } from '../lib/catalog.js';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(workDir, 'catalog-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return {
    root,
    write(task, content) {
      const dir = path.join(root, task);
      fs.mkdirSync(dir, { recursive: true });
      if (content !== undefined) fs.writeFileSync(path.join(dir, `${task}.md`), content);
      return dir;
    },
  };
}

test('catalog reads YAML metadata and reports unsupported briefings without writes', async (t) => {
  const f = fixture(t);
  const source = '---\nepic: https://example.com/EPIC-1\nepic_title: Faster publishing\nparent: https://example.com/TASK-2\nlocal_repositories: [app]\n---\n\n# First workspace\n\nKeep this.\n';
  const dir = f.write('first', source);
  f.write('legacy', '# Legacy workspace\n\n## Workspace\n\n| Epic | https://example.com/EPIC-1 |\n| Parent | https://example.com/TASK-3 |\n');
  f.write('empty');
  f.write('broken', '---\nepic: [unclosed\n---\n# Broken\n');
  const catalog = await listWorkspaces({ workDir: f.root });
  assert.equal(catalog.workspaces.length, 4);
  const first = catalog.workspaces.find((item) => item.id === 'first');
  const legacy = catalog.workspaces.find((item) => item.id === 'legacy');
  assert.equal(first.epic, 'https://example.com/EPIC-1');
  assert.match(legacy.error, /requires a YAML front-matter block/);
  assert.equal(first.epicTitle, 'Faster publishing');
  assert.equal(legacy.epicTitle, null);
  assert.equal(first.parent, null);
  assert.match(first.relations.issues[0].detail, /Invalid parent/);
  assert.equal(legacy.parent, null);
  assert.deepEqual(first.localRepos, ['app']);
  assert.ok(catalog.workspaces.find((item) => item.id === 'empty').error);
  assert.match(catalog.workspaces.find((item) => item.id === 'broken').error, /YAML/);
  const detail = await readWorkspace('first', { workDir: f.root });
  assert.equal(detail.markdown, '# First workspace\n\nKeep this.\n');
  assert.equal(detail.content, source);
  assert.equal(fs.readFileSync(path.join(dir, 'first.md'), 'utf8'), source);
  assert.equal('content' in first, false);
});

test('a malformed epic type affects only its own workspace', async (t) => {
  const f = fixture(t);
  f.write('invalid', '---\nepic: { key: issue }\n---\n# Invalid\n');
  f.write('valid', '---\n---\n# Valid\n');
  const result = await listWorkspaces({ workDir: f.root });
  assert.match(result.workspaces[0].error, /expected a string/);
  assert.equal(result.workspaces[1].error, null);
});

test('catalog resolves literal and field groups, retains their definitions, and isolates invalid groups', async (t) => {
  const f = fixture(t);
  f.write('literal', '---\ngroup: Publishing\nepic: https://example.com/EPIC-2\n---\n# Literal\n');
  f.write('field', '---\ngroup: $project\nproject: Publishing\n---\n# Field\n');
  f.write('epic', '---\ngroup: $epic\nepic: https://example.com/EPIC-1\nepic_title: Publishing\n---\n# Epic\n');
  f.write('missing', '---\ngroup: $project\n---\n# Missing\n');
  f.write('invalid', '---\ngroup: $project\nproject: [one, two]\n---\n# Invalid\n');
  f.write('ungrouped', '---\nepic: https://example.com/EPIC-1\n---\n# Ungrouped\n');
  const { workspaces } = await listWorkspaces({ workDir: f.root });
  const byId = Object.fromEntries(workspaces.map((item) => [item.id, item]));
  assert.equal(byId.literal.resolvedGroup.id, byId.field.resolvedGroup.id);
  assert.notEqual(byId.epic.resolvedGroup.id, byId.field.resolvedGroup.id);
  assert.equal(byId.epic.resolvedGroup.label, 'Publishing');
  assert.equal(byId.field.group, '$project');
  assert.equal(byId.missing.error, null);
  assert.equal(byId.missing.resolvedGroup, null);
  assert.equal(byId.ungrouped.resolvedGroup, null);
  assert.match(byId.invalid.error, /Invalid group/);
  assert.equal(byId.invalid.resolvedGroup, null);
  const detail = await readWorkspace('field', { workDir: f.root });
  assert.deepEqual(detail.resolvedGroup, byId.field.resolvedGroup);
  f.write('field', '---\ngroup: $project\nproject: Delivery\n---\n# Field\n');
  assert.equal((await readWorkspace('field', { workDir: f.root })).resolvedGroup.id, 'Delivery');
});

test('a malformed epic title affects only its own task', async (t) => {
  const f = fixture(t);
  f.write('invalid', '---\nepic_title: [not, text]\n---\n# Invalid\n');
  f.write('valid', '---\nepic: https://example.com/EPIC-1\n---\n# Valid\n');
  const result = await listWorkspaces({ workDir: f.root });
  assert.match(result.workspaces[0].error, /epic_title: expected a string/);
  assert.equal(result.workspaces[1].epicTitle, null);
  assert.equal(result.workspaces[1].error, null);
});

test('workspace IDs and briefing symlinks cannot escape the selected directory', async (t) => {
  const f = fixture(t);
  await assert.rejects(readWorkspace('../outside', { workDir: f.root }), /Invalid/);
  const dir = f.write('linked');
  const outside = path.join(scratchDir, `outside-${path.basename(f.root)}.md`);
  fs.writeFileSync(outside, '# Outside\n');
  t.after(() => fs.rmSync(outside, { force: true }));
  fs.symlinkSync(outside, path.join(dir, 'linked.md'));
  await assert.rejects(readWorkspace('linked', { workDir: f.root }), /outside its workspace/);
  fs.symlinkSync(path.dirname(outside), path.join(f.root, 'outside-directory'));
  await assert.rejects(readWorkspace('outside-directory', { workDir: f.root }), /outside the work directory/);
  assert.deepEqual((await listWorkspaces({ workDir: f.root })).workspaces.map((item) => item.id), ['linked']);
});

test('oversized briefings are reported without aborting discovery', async (t) => {
  const f = fixture(t);
  f.write('large', 'x'.repeat(2 * 1024 * 1024 + 1));
  const result = await listWorkspaces({ workDir: f.root });
  assert.match(result.workspaces[0].error, /2 MiB/);
});

test('CLI list and show produce JSON from the same catalog', (t) => {
  const f = fixture(t);
  f.write('sample', '---\nepic: https://example.com/EPIC-7\n---\n# Sample\n');
  const cli = new URL('../task.mjs', import.meta.url).pathname;
  const invoke = (args) => spawnSync(process.execPath, [cli, ...args, '--json'], {
    env: { ...process.env, WORK_SPACE_WORK_DIR: f.root }, encoding: 'utf8',
  });
  const listed = invoke(['list']);
  assert.equal(listed.status, 0, listed.stderr);
  assert.equal(JSON.parse(listed.stdout).tasks[0].epic, 'https://example.com/EPIC-7');
  const shown = invoke(['show', 'sample']);
  assert.equal(shown.status, 0, shown.stderr);
  assert.equal(JSON.parse(shown.stdout).markdown, '# Sample\n');
});


test('catalog reads nested Jira metadata and group', async (t) => {
  const f = fixture(t);
  f.write('nested', '---\ngroup: $jira.epic\njira:\n  url: https://example.com/ISSUE-1\n  issue_id: ISSUE-1\n  epic: https://example.com/EPIC-1\n  epic_title: Publishing\n  initiative: https://example.com/INIT-1\n---\n# Nested\n');
  const result = await readWorkspace('nested', { workDir: f.root });
  assert.equal(result.jira, 'https://example.com/ISSUE-1');
  assert.equal(result.epic, 'https://example.com/EPIC-1');
  assert.equal(result.initiative, 'https://example.com/INIT-1');
  assert.equal(result.resolvedGroup.label, 'Publishing');
});
