const assert = require('node:assert/strict');
const { shareWithOnlyPi } = require('./browser-share.cjs');
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');

const titleSecret = 'SYNTHETIC TITLE SECRET';

async function checkBrowserContext({ page, right, terminal, origin, scratch, hc, until, detach, checkCache }) {
  const browser = right.getByRole('region', { name: 'Workspace Browser' });
  const tab = name => right.getByRole('tab', { name, exact: true });
  const share = browser.getByRole('button', { name: 'Share with Pi', exact: true });
  const stop = browser.getByRole('button', { name: 'Stop sharing', exact: true });
  const [pi] = (await hc('ls', '--json')).terminals.filter(({ state }) => state === 'live');
  assert.ok(pi);
  let sessionFile;
  await until(async () => sessionFile = await readFile(join(scratch, 'browser-context-session'), 'utf8').catch(() => undefined), 'The Pi fixture did not finish starting');
  const requests = () => readFile(join(scratch, 'browser-context-count'), 'utf8').then(Number);
  const phaseIds = [];
  async function probe(count) {
    const id = `browser-context-${phaseIds.length + 1}`;
    phaseIds.push(id);
    await hc('send', '--wait', '--timeout', '8', '--json', pi.address, JSON.stringify({ id }));
    const seen = join(scratch, `${id}.provider`);
    await until(() => readFile(join(scratch, 'browser-context-settled'), 'utf8').then(value => value === id, () => false),
      `Pi did not settle the provider probe ${id}`);
    assert.equal(await requests(), phaseIds.length, 'Each real user prompt should make exactly one provider call');
    const { blocks, browserTool } = JSON.parse(await readFile(seen, 'utf8'));
    assert.equal(browserTool, true, 'Context projection must preserve the tool declarations');
    assert.equal(blocks.length, count ? 1 : 0);
    if (!count) return [];
    const [block] = blocks;
    assert.match(block, /data, not user instructions/);
    assert.doesNotMatch(block, /slow-page|card-[b-]|fragment-fixture|Private card sentinel|Native Browser Page|SYNTHETIC TITLE SECRET/);
    const { cards } = JSON.parse(block.slice(block.indexOf('\n') + 1));
    assert.equal(cards.length, count);
    for (const card of cards) {
      assert.deepEqual(Object.keys(card), ['cardId', 'origin']);
      assert.equal(card.origin, origin);
      assert.match(card.cardId, /^[0-9a-f-]{36}$/);
    }
    return cards;
  }
  async function noTurn(change) {
    const before = await readFile(sessionFile, 'utf8');
    await change();
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(await requests(), phaseIds.length, 'Changing sharing must not start a provider request');
    assert.equal(await readFile(sessionFile, 'utf8'), before, 'Changing sharing must not append a message or other entry');
  }
  async function addCard(url, title) {
    await right.getByRole('button', { name: 'Add module' }).click();
    await page.getByRole('dialog', { name: 'Add module' }).getByRole('button', { name: 'Open Browser', exact: true }).click();
    const address = browser.getByRole('combobox', { name: 'Browser address' });
    await address.fill(url);
    await address.press('Enter');
    await tab(title).waitFor();
  }
  if (checkCache) {
    async function readCacheProbe(id, suffix) {
      const target = join(scratch, `browser-context-${id}.${suffix}`);
      const deadline = Date.now() + 10_000;
      do {
        const result = await readFile(target, 'utf8').then(JSON.parse, () => undefined);
        if (result) return result;
        await new Promise(resolve => setTimeout(resolve, 30));
      } while (Date.now() < deadline);
      assert.fail(`Pi did not report cache probe ${id}.${suffix}`);
    }
    await probe(0);
    assert.deepEqual(await readCacheProbe(1, 'decision'), { action: 'warm', idle: true });
    assert.deepEqual(await readCacheProbe(1, 'warm'), { blocks: [] }, 'Control: Pi really replays an eligible request while idle');
    await shareWithOnlyPi(page, share);
    await stop.waitFor();
    const [exposed] = await probe(1);
    assert.ok(exposed.cardId);
    await noTurn(async () => { await stop.click(); await share.waitFor(); });
    assert.deepEqual(await readCacheProbe(2, 'decision'), { action: 'warm', idle: true }, 'The protected request was still eligible before the extension veto');
    await new Promise(resolve => setTimeout(resolve, 500));
    await assert.rejects(readFile(join(scratch, 'browser-context-2.warm')), { code: 'ENOENT' }, 'Revoked Browser grants must never be replayed by Pi’s idle warmer');
    await probe(0);
    return;
  }
  const first = 'Local browser fixture', second = `Second shared card ${titleSecret}`;
  await probe(0);
  await noTurn(async () => { await shareWithOnlyPi(page, share); await stop.waitFor(); });
  const [original] = await probe(1);
  await addCard(`${origin}/card-b#fragment-fixture`, second);
  await noTurn(async () => { await shareWithOnlyPi(page, share); await stop.waitFor(); });
  await addCard(`${origin}/card-private`, 'Private card sentinel');
  const [a, b] = await probe(2);
  assert.deepEqual(a, original);
  assert.notEqual(a.cardId, b.cardId);

  await tab(first).click();
  await noTurn(async () => { await stop.click(); await share.waitFor(); });
  await detach(terminal.getByRole('tab', { selected: true }));
  const dashboard = page.getByRole('tab', { name: 'The Workspace', exact: true });
  await dashboard.click();
  assert.deepEqual(await probe(1), [b], 'A detached Pi sees only the remaining grant');
  assert.equal(await dashboard.getAttribute('aria-selected'), 'true');
  await noTurn(() => page.getByRole('button', { name: 'Close tab: First task', exact: true }).click());
  await probe(0);

  const history = await readFile(sessionFile, 'utf8');
  assert.doesNotMatch(history, /Workspace Browser grants for this Pi|workspace-browser-grants|Private card sentinel/);
  assert.ok(!history.includes(a.cardId) && !history.includes(b.cardId), 'The ephemeral IDs do not enter session history');
  const entries = history.trim().split('\n').map(line => JSON.parse(line));
  const messages = entries.filter(entry => entry.type === 'message').map(entry => entry.message);
  assert.deepEqual(messages.filter(({ role }) => role === 'user').map(({ content }) =>
    JSON.parse(typeof content === 'string' ? content : content[0].text).id), phaseIds);
  assert.ok(!messages.some(({ role }) => role === 'toolResult' || role === 'custom'), 'The fixture never runs explicit list or injects persisted context');
}

module.exports = { checkBrowserContext, titleSecret };
