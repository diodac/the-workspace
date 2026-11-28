import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkHerdrInstallation, resolveHerdrExecutable } from './terminal/herdr-installation';

test('checks a Herdr executable without connecting to the core', async t => {
  const root = await mkdtemp(join(tmpdir(), 'workspace-herdr-check-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const hc = join(root, 'hc');
  assert.equal(await checkHerdrInstallation(hc), 'missing');
  await mkdir(hc);
  assert.equal(await checkHerdrInstallation(hc), 'missing');
  await rm(hc, { recursive: true });
  await writeFile(hc, '#!/bin/sh\n[ "$1" = --version ] || exit 1\nprintf "hc 0.1.21\\n"\n', { mode: 0o700 });
  assert.equal(await resolveHerdrExecutable(hc), hc);
  assert.equal(await checkHerdrInstallation(hc), 'ready');
  await writeFile(hc, '#!/bin/sh\nprintf "an unrelated program\\n"\n');
  assert.equal(await checkHerdrInstallation(hc), 'unusable');
  await writeFile(hc, '#!/bin/sh\nexit 42\n');
  assert.equal(await checkHerdrInstallation(hc), 'unusable');
});
