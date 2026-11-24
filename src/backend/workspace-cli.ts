import { jiraLinks } from '../shared/jira-links';
import { execFile } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { TaskDetail, TaskSummary, WorkspaceCatalog } from '../shared/desktop-api';

export type WorkspaceInventory = Omit<WorkspaceCatalog, 'tasks'> & { tasks: (TaskSummary & { directory?: string })[] };

export interface WorkspaceReader {
  listTasks(root: string): Promise<WorkspaceInventory>;
  readTask(root: string, id: string): Promise<TaskDetail & { directory: string }>;
}

const run = promisify(execFile);
const cliDirectory = '.agents/skills/the-workspace/scripts';
const taskId = /^[a-z0-9][a-z0-9._-]*$/;
export const isTaskId = (name: string) => taskId.test(name) && !name.includes('..');

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Unexpected response from the workspace CLI.');
  }
  return value as Record<string, unknown>;
}

function taskSummary(value: unknown): TaskSummary {
  const record = asRecord(value);
  const { id, title, archived, error, tags } = record;
  if (typeof id !== 'string' || typeof title !== 'string' || typeof archived !== 'boolean' || (error !== null && typeof error !== 'string')) {
    throw new Error('Unexpected task data from the workspace CLI.');
  }
  return { id, title, archived, error, jiraLinks: jiraLinks(record), tags: Array.isArray(tags) ? tags.filter((tag): tag is string => typeof tag === 'string') : [] };
}

async function callCli(root: string, args: string[]): Promise<unknown> {
  const cwd = join(root, cliDirectory);
  // Keep Node-wrapper notices on stderr; only the CLI's stdout is JSON.
  const script = 'exec bash "$1" bash -c \'exec node "$@" >&3\' bash task.mjs "${@:2}" 3>&1 1>&2';
  try {
    const { stdout } = await run('bash', ['-c', script, 'bash', join(root, 'tools/run-with-node.sh'), ...args], {
      cwd,
      encoding: 'utf8',
      timeout: 15_000,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, THE_WORKSPACE_TASKS_DIR: undefined, WORK_SPACE_WORK_DIR: undefined },
    });
    return JSON.parse(stdout) as unknown;
  } catch (error) {
    const failure = error as { stderr?: string; killed?: boolean };
    if (failure.killed) throw new Error('The workspace CLI did not respond in time.');
    const lines = failure.stderr?.trim().split('\n');
    if (lines?.length) throw new Error(`Workspace CLI: ${lines.at(-1)}`);
    throw new Error('Could not read JSON from the workspace CLI.');
  }
}

export type TagEdits = { add?: string[]; remove?: string[] };
export type WorkspaceWriter = { updateTags(root: string, id: string, edits: TagEdits): Promise<string[]> };

export function createWorkspaceCli(): WorkspaceReader & WorkspaceWriter {
  return {
    async updateTags(root, id, { add = [], remove = [] }) {
      if (!isTaskId(id)) throw new Error('Invalid task ID.');
      const result = taskSummary(await callCli(root, ['tags', id,
        ...remove.map(tag => `--remove-tag=${tag}`), ...add.map(tag => `--add-tag=${tag}`), '--json']));
      if (result.id !== id) throw new Error('Unexpected tag update response.');
      return result.tags;
    },
    async listTasks(directory) {
      const root = await realpath(directory);
      const requirements = [ ['tasks', 'directory'], [join(cliDirectory, 'task.mjs'), 'file'], ['tools/run-with-node.sh', 'file'] ] as const;
      for (const [entry, type] of requirements) {
        const info = await stat(join(root, entry)).catch(() => undefined);
        if (!(type === 'file' ? info?.isFile() : info?.isDirectory())) {
          throw new Error(`Not a The Workspace folder: missing ${entry}.`);
        }
      }
      const { tasks } = asRecord(await callCli(root, ['list', '--all', '--json']));
      if (!Array.isArray(tasks)) throw new Error('The workspace CLI did not return a task list.');
      return { root, tasks: tasks.map((item) => {
        const { path } = asRecord(item);
        return { ...taskSummary(item), directory: typeof path === 'string' ? path : undefined };
      }) };
    },
    async readTask(root, id) {
      if (!isTaskId(id)) throw new Error('Invalid task ID.');
      const result = asRecord(await callCli(root, ['show', id, '--json']));
      const summary = taskSummary(result);
      if (summary.id !== id || typeof result.markdown !== 'string' || typeof result.path !== 'string') throw new Error('The workspace CLI did not return the requested briefing.');
      return { ...summary, markdown: result.markdown, directory: result.path };
    },
  };
}
