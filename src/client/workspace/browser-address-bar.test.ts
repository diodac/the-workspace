import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BrowserCommand, BrowserState } from '../../shared/browser';
import { browserAddressBar, browserAddressControls, createBrowserAddressNavigation, initialBrowserAddress } from './browser-address-bar';

const first = 'https://example.test/current?query=value#section';
const second = 'example.test/pending';
const third = 'example.test/newer';
const thirdCommitted = 'https://example.test/newer';

function fixture({ blank = false } = {}) {
  let bar = initialBrowserAddress();
  let draft: string | undefined;
  let page: BrowserState = { id: 'card', url: '', addressRevision: 0, title: '', loading: false, canGoBack: false, canGoForward: false };
  const dispatch = (event: Parameters<typeof browserAddressBar>[1]) => { bar = browserAddressBar(bar, event); };
  const requests: { command: BrowserCommand; isCurrent: () => boolean; reply: (ok: boolean) => void }[] = [];
  const navigation = createBrowserAddressNavigation(dispatch, (command, isCurrent) => new Promise<boolean>(reply => {
    requests.push({ command, isCurrent, reply });
  }));
  function host(next: Partial<BrowserState>) {
    const revision = page.addressRevision;
    page = { ...page, ...next };
    if (next.addressReset) { draft = undefined; dispatch({ kind: 'reset' }); }
    else if (page.addressRevision !== revision) dispatch({ kind: 'commit', url: page.url });
  }
  if (!blank) host({ url: first, addressRevision: 1, externalPage: 'old-token' });
  return {
    host, requests, navigation,
    edit(text: string) { draft = text; dispatch({ kind: 'edit' }); },
    discardDraft() { draft = undefined; },
    go() {
      const { address } = browserAddressControls(bar, draft, page);
      draft = undefined;
      return navigation.navigate(address);
    },
    controls: () => browserAddressControls(bar, draft, page),
  };
}

test('manual address reset discards drafts and pending URLs without reviving them on a late reply', async () => {
  const f = fixture();
  f.edit(second);
  const go = f.go();
  f.edit(third);
  f.host({ url: '', addressRevision: 0, addressReset: true, externalPage: undefined });
  assert.deepEqual(f.controls(), { address: '', externalPage: undefined });
  f.requests[0].reply(false);
  await go;
  assert.deepEqual(f.controls(), { address: '', externalPage: undefined });
});

test('Go then Stop before commit restores the verified address with a fresh host token', async () => {
  const f = fixture();
  assert.deepEqual(f.controls(), { address: first, externalPage: 'old-token' });
  f.edit(second);
  const go = f.go();
  f.host({ loading: true, externalPage: undefined });
  assert.deepEqual(f.controls(), { address: second, externalPage: undefined });

  const stop = f.navigation.cancel();
  assert.deepEqual(f.requests.map(request => request.command), [{ action: 'navigate', url: second }, { action: 'cancel' }]);
  f.host({ loading: false, externalPage: 'fresh-token' }); // Same addressRevision; no document committed.
  assert.deepEqual(f.controls(), { address: second, externalPage: undefined });
  f.requests[1].reply(true);
  await stop; // Stop can acknowledge before Go reports its abort.
  assert.deepEqual(f.controls(), { address: first, externalPage: 'fresh-token' });
  assert.equal(f.requests[0].isCurrent(), false);
  f.requests[0].reply(false);
  await go;
  assert.deepEqual(f.controls(), { address: first, externalPage: 'fresh-token' });
});

test('the Stop acknowledgement and late Go abort preserve a newer edit draft', async () => {
  const f = fixture();
  f.edit(second);
  const go = f.go();
  f.host({ loading: true, externalPage: undefined });
  const stop = f.navigation.cancel();
  f.edit('unfinished newer address');
  f.requests[1].reply(true);
  await stop;
  f.host({ loading: false, externalPage: 'fresh-token' });
  f.requests[0].reply(false);
  await go;
  assert.deepEqual(f.controls(), { address: 'unfinished newer address', externalPage: undefined });
});

test('late abort and Stop replies cannot replace a newer pending navigation', async () => {
  const f = fixture();
  f.edit(second);
  const oldGo = f.go();
  f.host({ loading: true, externalPage: undefined });
  const oldStop = f.navigation.cancel();
  f.edit(third);
  const newGo = f.go();
  f.requests[0].reply(false);
  f.requests[1].reply(true);
  await Promise.all([oldGo, oldStop]);
  assert.equal(f.requests[0].isCurrent(), false);
  assert.equal(f.requests[1].isCurrent(), false);
  assert.equal(f.requests[2].isCurrent(), true);
  assert.deepEqual(f.controls(), { address: third, externalPage: undefined });

  f.host({ url: thirdCommitted, addressRevision: 2 });
  assert.deepEqual(f.controls(), { address: thirdCommitted, externalPage: undefined });
  f.host({ loading: false, externalPage: 'new-document-token' });
  f.requests[2].reply(true);
  await newGo;
  assert.deepEqual(f.controls(), { address: thirdCommitted, externalPage: 'new-document-token' });
});

test('a failed first Go on a blank card keeps the address available for retry', async () => {
  const f = fixture({ blank: true });
  const url = 'localhost:8765/not-ready';
  f.edit(url);
  const go = f.go();
  f.host({ loading: true });
  f.host({ loading: false, error: 'Could not load this page (ERR_CONNECTION_REFUSED).' });
  f.requests[0].reply(false);
  await go;
  assert.deepEqual(f.controls(), { address: url, externalPage: undefined });

  const retry = f.go(); // No second edit: submit the failed address straight from the field.
  assert.deepEqual(f.requests.map(({ command }) => command), [{ action: 'navigate', url }, { action: 'navigate', url }]);
  const committed = `http://${url}`;
  f.host({ url: committed, addressRevision: 1, externalPage: 'retry-token', error: undefined });
  f.requests[1].reply(true);
  await retry;
  assert.deepEqual(f.controls(), { address: committed, externalPage: 'retry-token' });
});

test('a rejected Go to the same address keeps the retry separate from the verified page', async () => {
  const f = fixture();
  const go = f.go();
  assert.deepEqual(f.controls(), { address: first, externalPage: undefined });
  f.requests[0].reply(false);
  await go;
  assert.deepEqual(f.controls(), { address: first, externalPage: undefined });
});

test('a failed Go cannot restore the old input after a newer edit', async () => {
  const f = fixture();
  f.edit(second);
  const go = f.go();
  f.edit('newer input');
  f.requests[0].reply(false);
  await go;
  assert.deepEqual(f.controls(), { address: 'newer input', externalPage: undefined });
  f.discardDraft();
  assert.deepEqual(f.controls(), { address: first, externalPage: 'old-token' });
});

test('an old Go failure cannot restore its address after a newer history command', async () => {
  const f = fixture();
  f.edit(second);
  const go = f.go();
  f.host({ loading: true, externalPage: undefined });
  const back = f.navigation.replace('back');
  assert.equal(f.requests[0].isCurrent(), false);
  f.requests[0].reply(false);
  await go;
  assert.deepEqual(f.controls(), { address: first, externalPage: undefined });
  f.host({ url: thirdCommitted, addressRevision: 2, loading: false, externalPage: 'new-token' });
  f.requests[1].reply(true);
  await back;
  assert.deepEqual(f.controls(), { address: thirdCommitted, externalPage: 'new-token' });
});
