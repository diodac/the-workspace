import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { lstat, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { findPiExecutable } from './agent';
import { snapshotPiHistory } from './pi-channel';
import { parsePiHistory } from './pi-history-model';

const exec = promisify(execFile);

export async function readPiHistory(channel: string, sessionId: string) {
  const directory = await mkdtemp(join(tmpdir(), 'workspace-pi-transcript-'));
  const path = join(directory, 'history.jsonl');
  try {
    await snapshotPiHistory(channel, sessionId, path);
    const file = await lstat(path);
    if (!file.isFile()) throw new Error('Pi returned an invalid history snapshot.');
    if (file.size > 64 * 1024 * 1024) throw new Error('This conversation is too large to view here. Use the HTML export instead.');
    const input = createReadStream(path, { encoding: 'utf8' });
    const lines = createInterface({ input, crlfDelay: Infinity });
    try { return await parsePiHistory(lines, sessionId); }
    finally { lines.close(); input.destroy(); }
  } finally { await rm(directory, { recursive: true, force: true }); }
}

export async function exportPiHistory(channel: string, sessionId: string, directory: string): Promise<string> {
  const input = join(directory, 'history.jsonl');
  const output = join(directory, 'history.html');
  const pi = await findPiExecutable();
  try {
    await snapshotPiHistory(channel, sessionId, input);
    await exec(pi, ['--export', input, output], { timeout: 30_000 }).catch((error: Error) => {
      throw new Error('Pi could not export the conversation history.', { cause: error });
    });
    return output;
  } finally {
    await rm(input, { force: true });
  }
}
