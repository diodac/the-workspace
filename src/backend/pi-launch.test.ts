import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { hasPiFeature, piBrowserLabel, piChannelFromLabels, piNotifyLabel, piProfileFile,
  preparePiIntegration, readPiLaunchProfile, type PiExtensionSpec, type PiIntegrationPlan } from './terminal/pi-launch';

test('one new Workspace extension reaches both launch roles by default', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'workspace-pi-profile-'));
  const specs: PiExtensionSpec[] = [
    { file: 'new-tool.ts' },
    { file: 'lead-only.ts', leadOnly: true },
    { file: 'worker-mailbox.ts', feature: 'delegation' },
    { file: 'task-only.ts', taskOnly: true },
  ];
  const plans: PiIntegrationPlan[] = [];
  try {
    await writeFile(join(directory, piProfileFile), JSON.stringify(specs));
    const profile = await readPiLaunchProfile(directory);
    assert.ok(hasPiFeature(profile, 'delegation'));
    const args = (...files: string[]) => files.flatMap(file => ['-e', join(directory, file)]);
    const lead = await preparePiIntegration(profile, { role: 'lead', task: true });
    plans.push(lead);
    assert.deepEqual(lead.args, args('new-tool.ts', 'lead-only.ts', 'worker-mailbox.ts', 'task-only.ts'));
    const worker = await preparePiIntegration(profile, { role: 'subagent', task: true });
    assert.deepEqual(worker.args, args('new-tool.ts', 'worker-mailbox.ts', 'task-only.ts'));
    assert.equal(worker.piChannel, undefined, 'A worker does not need the lead’s peer channel');
    const general = await preparePiIntegration(profile, { role: 'lead', task: false });
    plans.push(general);
    assert.deepEqual(general.args, args('new-tool.ts', 'lead-only.ts', 'worker-mailbox.ts'));
  } finally {
    await Promise.all([...plans.map(plan => plan.discard()), rm(directory, { recursive: true, force: true })]);
  }
});

test('a lead and its subagent get distinct private channels and alert identities', { skip: process.platform === 'win32' }, async () => {
  const profile = { directory: '/fixture', extensions: [
    { file: 'preview.ts', feature: 'preview' },
    { file: 'browser.ts', feature: 'browser', taskOnly: true },
    { file: 'alerts.ts', feature: 'notify' },
  ] } as const;
  const notifyEndpoint = '/fixture/notify.json';
  const settingsFile = '/fixture/.the-workspace/settings.json';
  const lead = await preparePiIntegration(profile, { role: 'lead', task: true, notifyEndpoint, settingsFile });
  try {
    const worker = await preparePiIntegration(profile, { role: 'subagent', task: true, notifyEndpoint, settingsFile });
    try {
      assert.deepEqual(worker.args, lead.args);
      assert.notEqual(lead.piChannel, worker.piChannel);
      assert.notEqual(lead.labels[piNotifyLabel], worker.labels[piNotifyLabel]);
      for (const plan of [lead, worker]) {
        assert.equal(plan.env.WORKSPACE_PI_PREVIEW_SOCKET, plan.piChannel);
        assert.equal(plan.env.WORKSPACE_SETTINGS_FILE, settingsFile);
        assert.equal(piChannelFromLabels(plan.labels), plan.piChannel);
        assert.equal((await stat(dirname(plan.piChannel!))).mode & 0o777, 0o700);
        assert.equal(plan.labels[piBrowserLabel], '1');
        assert.equal(plan.env.WORKSPACE_NOTIFY_ENDPOINT, notifyEndpoint);
        assert.equal(plan.env.WORKSPACE_NOTIFY_TOKEN, plan.labels[piNotifyLabel]);
      }
    } finally { await worker.discard(); }
    await assert.rejects(stat(dirname(worker.piChannel!)), { code: 'ENOENT' });
  } finally { await lead.discard(); }
});

test('an invalid or missing launch profile fails rather than loading unexpected files', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'workspace-pi-profile-'));
  try {
    await assert.rejects(readPiLaunchProfile(directory), /launch profile.*invalid/);
    for (const entries of [[{ file: '../outside.ts' }], [{ file: 'a.ts' }, { file: 'a.ts' }], [{ file: 'a.ts', leadOnly: 'yes' }]]) {
      await writeFile(join(directory, piProfileFile), JSON.stringify(entries));
      await assert.rejects(readPiLaunchProfile(directory), /launch profile.*invalid/);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});
