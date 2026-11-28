/**
 * Import first in every test that writes task folders or the workspace file. It points
 * the library at a throwaway hub — WORK_SPACE_WORK_DIR and WORK_SPACE_CODE_WORKSPACE —
 * so a test can never create, overwrite or delete anything in the real work/ or in
 * the-workspace.code-workspace, even when it crashes before its cleanup hook.
 *
 * The scratch dir sits inside test/ on purpose: the agent shell sandbox may not write
 * to os.tmpdir(). It is removed on process exit, pass or fail.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REAL_WORK_DIR = path.resolve(fileURLToPath(import.meta.url), '../../../../../../tasks');

export const scratchDir = fs.mkdtempSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '.scratch-'),
);
export const workDir = path.join(scratchDir, 'tasks');
// Not a *.code-workspace name: the agent sandbox refuses to write those.
export const codeWorkspacePath = path.join(scratchDir, 'scratch-workspace.json');

fs.mkdirSync(workDir);
fs.writeFileSync(codeWorkspacePath, '{\n\t"folders": [{ "path": "." }],\n\t"settings": {}\n}\n');

process.env.WORK_SPACE_WORK_DIR = workDir;
process.env.WORK_SPACE_CODE_WORKSPACE = codeWorkspacePath;

const { resolveWorkDir } = await import('../lib/paths.js');
if (path.resolve(resolveWorkDir()) === REAL_WORK_DIR) {
  throw new Error('work-space tests resolved the real work/ directory; refusing to run.');
}

process.on('exit', () => {
  fs.rmSync(scratchDir, { recursive: true, force: true });
});
