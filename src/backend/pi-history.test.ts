import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePiHistory } from './terminal/pi-history-model';

const header = { type: 'session', id: 'history-fixture' };
const compaction = { type: 'compaction', id: 'compact', summary: 'Checkpoint', systemMessage: { content: 'private checkpoint instructions' } };
const timestamp = '2025-01-01T10:00:00.000Z';
const message = (id: string, value: object) => ({ type: 'message', id, timestamp, message: value });
const block = (text: string) => ({ type: 'text', text });
async function* transcript(...entries: object[]) {
  for (const entry of entries) yield JSON.stringify(entry);
}

test('Pi history keeps the raw branch chronology and groups tool calls with their results', async () => {
  const png = { mimeType: 'image/png', data: 'aGVsbG8=' };
  const { items } = await parsePiHistory(transcript(header,
    message('system', { role: 'system', content: 'system instructions' }),
    message('first', { role: 'user', content: 'First question' }),
    message('tool', { role: 'assistant', content: [{ type: 'thinking', thinking: 'hidden' }, { type: 'toolCall', id: 'call', name: 'read', arguments: { path: 'example' } }] }),
    message('result', { role: 'toolResult', toolCallId: 'call', isError: true, content: [block('Not found'), { type: 'image', ...png }] }),
    message('answer', { role: 'assistant', content: [block('No file')] }),
    compaction,
    { type: 'custom_message', id: 'visible', display: true, content: 'After compaction' },
    { type: 'custom_message', id: 'hidden', display: false, content: 'Metadata' },
    message('image', { role: 'user', content: [{ type: 'image', ...png }, { type: 'image', data: 'abc', mimeType: 'image/svg+xml' }] }),
  ), 'history-fixture');
  assert.deepEqual(items.map(({ id, kind }) => [id, kind]), [
    ['first', 'message'], ['tool:1', 'activity'], ['answer', 'message'], ['compact', 'compaction'], ['visible', 'message'], ['image', 'message'],
  ]);
  assert.deepEqual(items[1], { kind: 'activity', id: 'tool:1', tools: [{ id: 'tool:1', name: 'read', input: '{\n  "path": "example"\n}', output: 'Not found', images: [png], failed: true }] });
  assert.deepEqual(items.at(-1), { kind: 'message', id: 'image', role: 'user', timestamp, text: '', images: [png] });
  assert.deepEqual(items[3], { kind: 'compaction', id: 'compact', timestamp: '', summary: 'Checkpoint' });
});

test('Pi history works before compaction, including an empty conversation', async () => {
  const question = message('first', { role: 'user', content: 'First question' });
  assert.deepEqual(await parsePiHistory(transcript(header, question), 'history-fixture'), {
    sessionId: 'history-fixture', items: [{ kind: 'message', id: 'first', role: 'user', timestamp, text: 'First question', images: [] }],
  });
  assert.deepEqual(await parsePiHistory(transcript(header), 'history-fixture'), { sessionId: 'history-fixture', items: [] });
});

test('Pi history rejects stale session IDs and missing transcripts', async () => {
  await assert.rejects(parsePiHistory(transcript(header, compaction), 'other'), /different conversation/);
  await assert.rejects(parsePiHistory(transcript(), 'history-fixture'), /did not return a conversation/);
});
