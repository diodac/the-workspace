import { strict as assert } from 'node:assert';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { formatTextNote } from '../shared/text-note';
import installResponsePreview, { appendToDraft } from './terminal/pi-response-preview';
import { appendPiFileDraft, subagentForwarding } from './terminal/pi-channel';
import { createWorkspaceFiles } from './workspace-files';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jSxoAAAAASUVORK5CYII=', 'base64');

test('quotes use the Pi text note format with an optional plain-text comment', () => {
  const note = '[Text note]\n{\n  "source": "tasks/example.md:1:1",\n  "quote": "first\\nsecond"\n}';
  assert.equal(formatTextNote('tasks/example.md:1:1', 'first\nsecond'), note);
  assert.equal(formatTextNote('tasks/example.md:1:1', 'first\nsecond', 'My comment\nNext line'), `${note}\nMy comment\nNext line`);
});

test('appended text reuses an empty line and leaves the cursor on a new one', () => {
  assert.equal(appendToDraft('', 'quote'), 'quote\n');
  assert.equal(appendToDraft('existing', 'quote'), 'existing\nquote\n');
  assert.equal(appendToDraft('existing\n', 'quote\n'), 'existing\nquote\n');
  assert.equal(appendToDraft('existing\n\n', 'quote'), 'existing\n\nquote\n');
});

test('Pi stages files in the exact conversation and turns a kept image marker into an attachment only on submit', { skip: process.platform === 'win32' }, async t => {
  const root = await realpath(await mkdtemp('/tmp/ws-pi-draft-file-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const socket = join(root, 'preview.sock');
  const files = createWorkspaceFiles({ listTasks: async () => ({ root, tasks: [] }), readTask: async () => { throw new Error('Unexpected task lookup'); } });
  const isTTY = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
  Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
  t.after(() => { if (isTTY) Object.defineProperty(process.stdout, 'isTTY', isTTY); else Reflect.deleteProperty(process.stdout, 'isTTY'); });
  const env = { WORKSPACE_PI_PREVIEW_SOCKET: socket, WORKSPACE_INBOX_RESPONSES: '', WORKSPACE_DELEGATION_ID: '' };
  const before = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  t.after(() => { for (const [key, value] of Object.entries(before)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  Object.assign(process.env, env);

  await writeFile(join(root, 'local report.pdf'), 'PDF fixture; do not inject this body');
  await writeFile(join(root, 'Diagram 🪄.png'), png);
  const reference = await files.draftFile(root, 'local report.pdf');
  const image = await files.draftFile(root, 'Diagram 🪄.png');
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  let id = 'conversation-a';
  let draft = 'Existing unsent prompt';
  const notices: string[] = [];
  const context = { hasUI: true, sessionManager: { getSessionId: () => id, getBranch: () => [] }, ui: {
    getEditorText: () => draft, setEditorText: (text: string) => { draft = text; }, notify: (text: string) => notices.push(text),
  } };
  installResponsePreview({ on: (name, handler) => handlers.set(name, handler as (...args: unknown[]) => unknown),
    registerMarkdownTransformer() {}, registerEntryRenderer() {} });
  const event = (name: string, value: unknown = {}) => handlers.get(name)?.(value, context);
  const submit = (text: string, images?: unknown[], source = 'interactive') => event('input', { source, text, images });
  await event('session_start');
  try {
    // A live preview channel without the delegation handler is not an IPC failure.
    assert.equal(await subagentForwarding(socket), null);
    assert.equal(await subagentForwarding(socket, true), null);
    const append = (file: typeof reference, sessionId = id) => appendPiFileDraft(socket, sessionId, file, () => {});
    await assert.rejects(append(image, 'other-conversation'), /no longer open/);
    assert.equal(draft, 'Existing unsent prompt');
    assert.equal(await append(reference), 'reference');
    assert.equal(draft, `Existing unsent prompt\nLocal file: ${JSON.stringify(reference.path)}\n`);
    assert.doesNotMatch(draft, /do not inject/);
    assert.equal(await append(image), 'image');
    assert.match(draft, /\[Workspace image [a-f0-9]{12}: Diagram 🪄\.png\]\n$/);
    assert.doesNotMatch(draft, /iVBOR/);
    const marker = draft.trimEnd().split('\n').at(-1)!;
    await writeFile(image.path, 'Replaced on disk after attach');
    const previousImage = { type: 'image', data: 'other image', mimeType: 'image/jpeg' };
    assert.deepEqual(await submit(draft, [previousImage]), { action: 'transform',
      text: draft.replace(marker, 'Image: "Diagram 🪄.png"'), images: [previousImage, { type: 'image', mimeType: 'image/png', data: png.toString('base64') }] });
    assert.equal(await submit(draft.replace(marker, '')), undefined, 'Deleting the marker does not send the image');
    assert.equal(await submit(draft, [], 'extension'), undefined, 'Extension prompts never consume the interactive draft attachment');
    assert.deepEqual(await submit('A stale [Workspace image 0123456789ab: old.png]'), { action: 'handled' });
    assert.match(notices[0], /no longer attached/);
    await assert.rejects(append(image), /selected file changed/);
    draft = '/settings';
    await assert.rejects(append(reference), /current Pi command/);
    assert.equal(draft, '/settings');
    draft = 'Keep draft';
    await event('ui_prompt_start');
    await assert.rejects(append(reference), /open Pi prompt/);
    await event('ui_prompt_end');
    id = 'conversation-b';
    await assert.rejects(append(reference, 'conversation-a'), /no longer open/);
    assert.equal(draft, 'Keep draft');
  } finally { await event('session_shutdown', { reason: 'reload' }); }
});

test('only regular, directly reachable workspace files can be staged', { skip: process.platform === 'win32' }, async t => {
  const root = await realpath(await mkdtemp('/tmp/ws-pi-draft-path-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const files = createWorkspaceFiles({ listTasks: async () => ({ root, tasks: [] }), readTask: async () => { throw new Error('Unexpected task lookup'); } });
  await mkdir(join(root, '.the-workspace'));
  await writeFile(join(root, 'known.txt'), 'Fixture');
  await symlink(join(root, 'known.txt'), join(root, 'linked.txt'));
  await assert.rejects(files.draftFile(root, '../elsewhere.txt'), /outside the workspace/);
  await assert.rejects(files.draftFile(root, 'linked.txt'), /Symbolic links/);
  await assert.rejects(files.draftFile(root, '.the-workspace/internal'), /cannot be attached/);
  await assert.rejects(files.draftFile(root, ''), /Only regular/);
});
