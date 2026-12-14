import { applyWorkshop } from '../shared/canvas-workshop.mts';
import { applyBatch } from '../shared/canvas-batch.mts';
import { randomUUIDv7 } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { readdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import example from '../../prototypes/canvas/example.canvas.json';
import { createCanvasCard, editCanvasItem, emptyCanvas, isCanvasArtifactFolder, isCanvasPath, move, validate, type CanvasFileName, type CanvasSnapshot } from '../shared/canvas.mts';
import { isTaskId } from '../shared/workspace-links';
import { canvasPath, createCanvasFile, loadCanvas, save } from './canvas-file.mts';
import { applyCanvasTransaction } from './canvas-transaction';
import type { WorkspaceReader } from './workspace-cli';

const sample = validate(example);
const snapshot = ({ diagram, etag }: NonNullable<ReturnType<typeof loadCanvas>>): CanvasSnapshot => ({ diagram, revision: etag });

async function listCanvasPaths(directory: string, checkScope: () => void) {
  const files: CanvasFileName[] = [];
  const pending = [''];
  while (pending.length) {
    const folder = pending.pop()!;
    const dir = join(directory, ...folder.split('/'));
    checkScope();
    let entries;
    try {
      if (await realpath(dir) !== dir) continue;
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (folder && (code === 'ENOENT' || code === 'ENOTDIR')) continue;
      throw error;
    }
    for (const entry of entries) {
      const path = folder ? `${folder}/${entry.name}` : entry.name;
      if (entry.isFile() && isCanvasPath(path)) files.push(path);
      else if (entry.isDirectory() && isCanvasArtifactFolder(path)) pending.push(path);
    }
  }
  checkScope();
  return files.sort();
}

export function createTaskCanvas(workspace: WorkspaceReader) {
  type Loaded = NonNullable<ReturnType<typeof loadCanvas>>;
  // One bounded journal for the desktop session; never record reads, CLI writes or no-ops.
  const history: { file: string; after: string; before: Buffer }[] = [];
  function clear(file: string) {
    for (let i = history.length - 1; i >= 0; i--) if (history[i].file === file) history.splice(i, 1);
  }
  function latest(file: string, revision: string) {
    const entry = history.findLast(e => e.file === file);
    if (entry && entry.after !== revision) { clear(file); return undefined; }
    return entry;
  }
  function view(file: string, current: Loaded): CanvasSnapshot {
    return { ...snapshot(current), canUndo: !!latest(file, current.etag) };
  }
  function write(file: string, current: Loaded, diagram: Loaded['diagram']) {
    const saved = save(file, current, diagram);
    latest(file, current.etag);
    if (saved.etag !== current.etag) {
      history.push({ file, before: current.bytes, after: saved.etag });
      if (history.length > 64) history.shift();
    }
    return view(file, saved);
  }
  async function directoryFor(root: string, id: string, checkScope: () => void) {
    if (!isTaskId(id)) throw new Error('Invalid task ID.');
    const task = await workspace.readTask(root, id);
    checkScope();
    if (task.id !== id || task.archived || task.error) throw new Error('The task does not have a writable canvas.');
    const tasks = join(root, 'tasks');
    const directory = resolve(task.directory);
    const leaf = relative(tasks, directory);
    const parts = leaf.split(sep);
    if (!isAbsolute(task.directory) || isAbsolute(leaf) || parts.length % 2 !== 1 || parts.at(-1) !== id
      || parts.some((part, index) => index % 2 === 0 ? !isTaskId(part) : part !== 'tasks')
      || realpathSync(directory) !== directory) throw new Error('The canvas must be in a regular task directory inside the active workspace.');
    return directory;
  }
  return {
    async list(root: string, id: string, checkScope: () => void) {
      return listCanvasPaths(await directoryFor(root, id, checkScope), checkScope);
    },
    async read(root: string, id: string, name: string, checkScope: () => void): Promise<CanvasSnapshot | null> {
      const file = canvasPath(await directoryFor(root, id, checkScope), name);
      checkScope();
      const current = loadCanvas(file);
      if (!current) { clear(file); return null; }
      return view(file, current);
    },
    async create(root: string, id: string, name: string, example: boolean, checkScope: () => void): Promise<CanvasSnapshot> {
      const directory = await directoryFor(root, id, checkScope);
      const file = canvasPath(directory, name);
      checkScope();
      const created = createCanvasFile(directory, name, example ? sample : emptyCanvas);
      clear(file);
      return view(file, created);
    },
    async edit(root: string, id: string, name: string, revision: string, change: unknown, checkScope: () => void): Promise<CanvasSnapshot> {
      const file = canvasPath(await directoryFor(root, id, checkScope), name);
      checkScope();
      const current = loadCanvas(file);
      if (!current || current.etag !== revision) throw new Error('Canvas changed while editing. Cancel and reopen the editor to use the latest version.');
      if (change && typeof change === 'object' && 'kind' in change && change.kind === 'undo') {
        const entry = latest(file, current.etag);
        if (!entry) throw new Error('No local change to undo at this revision.');
        const restored = save(file, current, validate(JSON.parse(entry.before.toString('utf8'))));
        history.splice(history.indexOf(entry), 1);
        // save() canonicalizes even if the original snapshot came from a hand-edited file.
        const previous = history.findLast(e => e.file === file);
        if (previous) previous.after = restored.etag;
        return view(file, restored);
      }
      if (change && typeof change === 'object' && 'kind' in change && change.kind === 'workshop') {
        return write(file, current, applyWorkshop(current.diagram, change, randomUUIDv7));
      }
      if (change && typeof change === 'object' && 'kind' in change && change.kind === 'batch') {
        return write(file, current, applyBatch(current.diagram, change, randomUUIDv7));
      }
      if (change && typeof change === 'object' && 'kind' in change && (change.kind === 'create-node' || change.kind === 'create-connected-node' || change.kind === 'duplicate-node')) {
        return write(file, current, createCanvasCard(current.diagram, change, randomUUIDv7()));
      }
      return write(file, current, editCanvasItem(current.diagram, change));
    },
    async transact(root: string, id: string, name: string, revision: string | null, operations: unknown, checkScope: () => void) {
      const directory = await directoryFor(root, id, checkScope);
      const file = canvasPath(directory, name);
      checkScope();
      const current = loadCanvas(file);
      if (revision === null ? current !== null : !current || current.etag !== revision) {
        throw new Error(revision === null ? 'A Canvas with that name already exists.' : 'The Canvas changed on disk. Read its latest revision before editing.');
      }
      const { diagram, aliases } = applyCanvasTransaction(current?.diagram ?? emptyCanvas, operations);
      if (current) return { revision: write(file, current, diagram).revision, aliases };
      const created = createCanvasFile(directory, name, diagram);
      clear(file);
      return { revision: created.etag, aliases };
    },
    async move(root: string, id: string, name: string, revision: string, positions: unknown, checkScope: () => void): Promise<CanvasSnapshot> {
      const file = canvasPath(await directoryFor(root, id, checkScope), name);
      checkScope();
      const current = loadCanvas(file);
      if (!current || current.etag !== revision) throw new Error('The canvas changed on disk. Your edits have not been saved.');
      return write(file, current, move(current.diagram, positions));
    },
  };
}
