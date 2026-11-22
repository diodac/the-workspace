import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { formatTextNote } from '../shared/text-note';
import { appendToDraft } from './terminal/pi-response-preview';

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
