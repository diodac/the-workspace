import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browserAddress, browserUrl, isLocalBrowserUrl, readBrowserToolAction } from '../shared/browser';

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
