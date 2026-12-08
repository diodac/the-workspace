import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browserAddress, browserScrollDefault, browserScrollLimit, browserSelectValueLimit, browserUrl, browserWaitDefault, browserWaitLimit, isLocalBrowserUrl, readBrowserToolAction } from '../shared/browser';

test('Browser accepts HTTP(S) without credentials and distinguishes loopback origins', () => {
  for (const input of ['http://localhost:3000', 'http://127.0.0.1', 'https://[::1]:8000/ui']) assert.equal(isLocalBrowserUrl(browserUrl(input)!), true);
  for (const input of ['https://localhost.example.com', 'https://google.pl/', 'http://192.168.0.1']) assert.equal(isLocalBrowserUrl(browserUrl(input)!), false);
  for (const input of ['http://localhost@invalid.test/', 'http://user:pass@localhost/', 'file:///tmp/test', 'javascript:example()', 'localhost:3000']) {
    assert.equal(browserUrl(input), undefined);
  }
});

test('the address bar infers HTTPS for public hosts and HTTP for loopback', () => {
  assert.equal(browserAddress(' google.pl ')?.href, 'https://google.pl/');
  assert.equal(browserAddress('example.com:8443/path?q=1')?.href, 'https://example.com:8443/path?q=1');
  assert.equal(browserAddress('localhost:3000')?.href, 'http://localhost:3000/');
  assert.equal(browserAddress('127.0.0.1:443/path')?.href, 'http://127.0.0.1:443/path');
  assert.equal(browserAddress('[::1]:8080')?.href, 'http://[::1]:8080/');
  assert.equal(browserAddress('http://example.com')?.href, 'http://example.com/');
  assert.equal(browserAddress('https://localhost:3000')?.href, 'https://localhost:3000/');
  for (const address of ['file:///tmp/private', 'file:/tmp/private', 'javascript:alert(1)', 'user@google.pl', '/relative/path', 'two words']) {
    assert.equal(browserAddress(address), undefined);
  }
});

test('Browser tool commands restrict operations and bound inputs', () => {
  const ref = '01234567-0123-4567-8901-012345678901:1';
  assert.deepEqual(readBrowserToolAction({ action: 'fill', ref, text: 'example' }), { action: 'fill', ref, text: 'example' });
  assert.throws(() => readBrowserToolAction({ action: 'fill', ref, text: 'x'.repeat(4097) }));
  assert.throws(() => readBrowserToolAction({ action: 'click', ref: 'button' }));
  assert.deepEqual(readBrowserToolAction({ action: 'press', ref, key: 'ArrowDown' }), { action: 'press', ref, key: 'ArrowDown' });
  assert.throws(() => readBrowserToolAction({ action: 'press', key: 'Enter' }));
  for (const key of ['Ctrl+L', 'a', 'F12', ['Enter']]) assert.throws(() => readBrowserToolAction({ action: 'press', ref, key }));
  const screenshotId = ref.split(':')[0];
  const clickPoint = { action: 'click-point', screenshotId, x: 0, y: 1199 };
  assert.deepEqual(readBrowserToolAction(clickPoint), clickPoint);
  for (const x of [-1, 1200, 2.5, '10', NaN, Infinity]) assert.throws(() => readBrowserToolAction({ ...clickPoint, x }));
  assert.throws(() => readBrowserToolAction({ ...clickPoint, screenshotId: ref }));
  assert.throws(() => readBrowserToolAction({ action: 'evaluate', code: 'return document.title' }));
  assert.throws(() => readBrowserToolAction({ action: 'open', url: 'file:///tmp/private' }));
  assert.throws(() => readBrowserToolAction({ action: 'open', url: 'google.pl' }));
  assert.deepEqual(readBrowserToolAction({ action: 'open', url: 'https://example.test' }), { action: 'open', url: 'https://example.test' });
});

test('Playwright accepts bounded locators and actions, not executable scripts or other targets', () => {
  const locator = [{ by: 'role', role: 'dialog', name: 'Edit' }, { by: 'role', role: 'button', name: 'Save', nth: 0 }];
  const click = { action: 'locator', operation: 'click', locator };
  assert.deepEqual(readBrowserToolAction(click), { ...click, timeoutMs: 5000 });
  assert.deepEqual(readBrowserToolAction({ action: 'aria-snapshot', locator }), { action: 'aria-snapshot', locator });
  assert.deepEqual(readBrowserToolAction({ ...click, operation: 'wait' }), { ...click, operation: 'wait', state: 'visible', timeoutMs: 5000 });
  assert.deepEqual(readBrowserToolAction({ ...click, operation: 'select', option: { value: '' } }), { ...click, operation: 'select', option: { value: '' }, timeoutMs: 5000 });
  for (const input of [{ ...click, code: 'document.cookie' }, { ...click, operation: 'evaluate' }, { ...click, timeoutMs: 30001 },
    { ...click, locator: [] }, { ...click, locator: [{ by: 'css', text: 'iframe >> internal:control=enter-frame >> body' }] },
    { ...click, locator: [{ by: 'role', role: 'button[name=/secret/]' }] }, { ...click, locator: [{ by: 'text', text: 'Save', nth: -1 }] },
    { ...click, operation: 'select', option: { label: 'x', value: 'x' } }]) assert.throws(() => readBrowserToolAction(input));
});

test('Browser lists grants without a target and preserves an explicit card ID on every card action', () => {
  const cardId = '01234567-0123-4567-8901-012345678901';
  const screenshotId = '89abcdef-0123-4567-8901-012345678901';
  const ref = `${screenshotId}:1`;
  assert.deepEqual(readBrowserToolAction({ action: 'list' }), { action: 'list' });
  for (const options of [{ cardId }, { url: 'https://example.test' }, { scope: { type: 'form', id: 'example' } }]) {
    assert.throws(() => readBrowserToolAction({ action: 'list', ...options }), /does not take parameters/);
  }
  for (const action of [{ action: 'snapshot' }, { action: 'screenshot' }, { action: 'open', url: 'https://example.test' },
    { action: 'click', ref }, { action: 'click-point', screenshotId, x: 1, y: 2 }, { action: 'fill', ref, text: '' },
    { action: 'press', ref, key: 'Enter' }, { action: 'hover', ref }, { action: 'select', ref, value: '' },
    { action: 'scroll', direction: 'up', pixels: 20 }, { action: 'wait', until: { kind: 'element-gone', id: 'example' }, timeoutMs: 10 }]) {
    assert.deepEqual(readBrowserToolAction({ ...action, cardId }), { ...action, cardId });
    for (const invalid of [null, 123, 'first', '', `${cardId}\n`, [cardId]]) {
      assert.throws(() => readBrowserToolAction({ ...action, cardId: invalid }), /Invalid Browser cardId/);
    }
  }
});

test('Browser diagnostics accepts only an explicit card ID and no protocol, page, or timing parameters', () => {
  const cardId = '01234567-0123-4567-8901-012345678901';
  const action = { action: 'diagnostics', cardId };
  assert.deepEqual(readBrowserToolAction(action), action);
  for (const invalid of [undefined, null, 123, 'current', '', `${cardId}\n`, [cardId]]) {
    assert.throws(() => readBrowserToolAction({ ...action, cardId: invalid }), /explicit cardId/);
  }
  for (const extra of [{ url: 'http://127.0.0.1' }, { code: 'document.cookie' }, { method: 'Network.getResponseBody' },
    { timeoutMs: 10 }, { include: ['headers'] }, { ref: `${cardId}:1` }]) {
    assert.throws(() => readBrowserToolAction({ ...action, ...extra }), /no other parameters/);
  }
});

test('Browser scroll uses one bounded axis and an optional snapshot ref', () => {
  const ref = '01234567-0123-4567-8901-012345678901:101';
  const scroll = { action: 'scroll', direction: 'down' };
  assert.deepEqual(readBrowserToolAction(scroll), { ...scroll, pixels: browserScrollDefault });
  for (const direction of ['up', 'down', 'left', 'right']) {
    for (const pixels of [1, browserScrollLimit]) {
      const panel = { action: 'scroll', direction, pixels, ref };
      assert.deepEqual(readBrowserToolAction(panel), panel);
    }
  }
  for (const direction of [undefined, null, 'diagonal', 'Down', ['down']]) {
    assert.throws(() => readBrowserToolAction({ ...scroll, direction }), /direction/);
  }
  for (const pixels of [-1, 0, 1.5, browserScrollLimit + 1, '600', NaN, Infinity, null]) {
    assert.throws(() => readBrowserToolAction({ ...scroll, pixels }), /pixels/);
  }
  for (const ref of [null, '', '#panel', 'scrollable-panel']) assert.throws(() => readBrowserToolAction({ ...scroll, ref }), /scroll region ref/);
  assert.throws(() => readBrowserToolAction({ ...scroll, selector: '#panel' }), /Unexpected/);
  assert.throws(() => readBrowserToolAction({ ...scroll, x: 8 }), /Unexpected/);
});

test('Browser hover and select require a ref and select preserves the exact option value', () => {
  const ref = '01234567-0123-4567-8901-012345678901:1';
  const hover = { action: 'hover', ref };
  assert.deepEqual(readBrowserToolAction(hover), hover);
  for (const value of ['', ' value ', 'x'.repeat(browserSelectValueLimit)]) {
    const select = { action: 'select', ref, value };
    assert.deepEqual(readBrowserToolAction(select), select);
  }
  for (const value of [undefined, null, 0, ['value'], 'x'.repeat(browserSelectValueLimit + 1)]) {
    assert.throws(() => readBrowserToolAction({ action: 'select', ref, value }), /exact option value/);
  }
  for (const action of [hover, { action: 'select', ref, value: 'x' }]) {
    for (const ref of [undefined, 'select[name=study]']) assert.throws(() => readBrowserToolAction({ ...action, ref }));
    assert.throws(() => readBrowserToolAction({ ...action, code: 'alert(0)' }));
  }
  assert.throws(() => readBrowserToolAction({ ...hover, x: 20, y: 20 }));
});

test('Browser scopes use a form or dialog name or DOM id, not a selector', () => {
  assert.deepEqual(readBrowserToolAction({ action: 'snapshot' }), { action: 'snapshot' });
  for (const scope of [{ type: 'form', name: 'Study details' }, { type: 'dialog', id: 'edit:dialog-1' }]) {
    assert.deepEqual(readBrowserToolAction({ action: 'snapshot', scope }), { action: 'snapshot', scope });
  }
  for (const scope of [null, 'form', [], { type: 'body', id: 'root' }, { type: 'form' }, { type: 'form', name: '\t' },
    { type: 'form', id: '#form' }, { type: 'dialog', id: 'a'.repeat(161) }, { type: 'dialog', name: 'a'.repeat(161) },
    { type: 'form', id: 'edit', name: 'Edit' }, { type: 'form', name: 'Edit', code: 'document' }]) {
    assert.throws(() => readBrowserToolAction({ action: 'snapshot', scope }), /browser scope/);
    assert.throws(() => readBrowserToolAction({ action: 'wait', scope, until: { kind: 'element-gone', id: 'spinner' } }), /browser scope/);
  }
});

test('Browser wait bounds time and validates the target for each condition', () => {
  for (const until of [{ kind: 'text-present', text: 'Changes saved' }, { kind: 'text-absent', text: 'Saving…' },
    { kind: 'element-gone', id: 'save-spinner' }, { kind: 'control-ready', label: 'Save' }]) {
    assert.deepEqual(readBrowserToolAction({ action: 'wait', until }), { action: 'wait', until, timeoutMs: browserWaitDefault });
    const scoped = { action: 'wait', until, timeoutMs: browserWaitLimit, scope: { type: 'form', id: 'edit' } };
    assert.deepEqual(readBrowserToolAction(scoped), scoped);
  }
  const valid = { action: 'wait', until: { kind: 'control-ready', label: 'Save' } };
  for (const timeoutMs of [-1, 0, 1.5, browserWaitLimit + 1, '5000', NaN, Infinity, null]) {
    assert.throws(() => readBrowserToolAction({ ...valid, timeoutMs }), /timeoutMs/);
  }
  assert.throws(() => readBrowserToolAction({ ...valid, ref: 'not used' }), /Unexpected/);
  for (const until of [undefined, null, [], { kind: 'evaluate', text: 'true' }, { kind: 'text-present', text: ' ' },
    { kind: 'text-absent', text: 'x'.repeat(513) }, { kind: 'element-gone', id: '.wrapper > #spinner' },
    { kind: 'control-ready', ref: 'not used' }, { kind: 'control-ready', label: 'a'.repeat(161) },
    { kind: 'element-gone', id: 'spinner', code: 'document' }]) {
    assert.throws(() => readBrowserToolAction({ action: 'wait', until }), /wait condition/);
  }
});
