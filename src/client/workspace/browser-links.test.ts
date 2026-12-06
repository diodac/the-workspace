import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browserLinkAttachments, browserLinkTarget } from './browser-links';

const click = { isTrusted: true, button: 0, detail: 1, ctrlKey: true, metaKey: false, altKey: false, shiftKey: false };
const url = 'https://example.test/a?b=1#c';

test('only a trusted modified primary mouse action can follow a web link', () => {
  assert.equal(browserLinkTarget(click, url, false), url);
  assert.equal(browserLinkTarget(click, url, true), url);
  const command = { ...click, ctrlKey: false, metaKey: true };
  assert.equal(browserLinkTarget(command, url, true), url);
  assert.equal(browserLinkTarget(command, url, false), undefined);
  for (const change of [{ isTrusted: false }, { button: 1 }, { button: 2 }, { detail: 0 }, { ctrlKey: false }, { altKey: true }, { shiftKey: true }]) {
    assert.equal(browserLinkTarget({ ...click, ...change }, url, false), undefined);
  }
  for (const href of ['workspace://task/example', 'workspace://pi/response/example', 'file:///path', 'javascript:alert(1)', 'https://u:p@example.test/']) {
    assert.equal(browserLinkTarget(click, href, true), undefined);
  }
});

test('terminal link candidates never silently substitute a different Pi', () => {
  const a = { moduleId: 'module-a', attachment: 'attachment-a', label: 'A' };
  const b = { moduleId: 'module-b', attachment: 'attachment-b', label: 'B' };
  assert.deepEqual(browserLinkAttachments([a, b], b), [b.attachment]);
  assert.deepEqual(browserLinkAttachments([a, b], { ...b, attachment: 'stale' }), []);
  assert.deepEqual(browserLinkAttachments([a, b], { ...b, moduleId: 'other' }), []);
  assert.deepEqual(browserLinkAttachments([a, b]), [a.attachment, b.attachment]);
  assert.deepEqual(browserLinkAttachments([a]), [a.attachment]);
  assert.deepEqual(browserLinkAttachments([]), []);
});
