const assert = require('node:assert/strict');

const playwrightPage = `<!doctype html><title>Local browser fixture</title>
  <meta http-equiv="Content-Security-Policy" content="require-trusted-types-for 'script'">
  <h1>Playwright fixture</h1>
  <button id="ref-click">Check reference</button>
  <div contenteditable="true" role="textbox" aria-label="Editor">Replace me</div>
  <label>Account name <input placeholder="Account placeholder" data-testid="account"></label>
  <input id="private" type="password" aria-label="Private password fixture" value="PASSWORD-FIXTURE-ONLY">
  <button aria-labelledby="private">Other control</button>
  <label>Notify <input type="checkbox"></label>
  <label>Region <select><option value="eu">Europe</option><option value="na">North America</option></select></label>
  <button id="prepare">Prepare</button><button>Duplicate</button><button>Duplicate</button>
  <a href="http://localhost:1/unsafe">Outside origin</a>
  <a href="/fixture-export" download="fixture-http.txt">Export HTTP</a>
  <button id="export-blob">Export from page</button>
  <iframe srcdoc="<button>Inside a frame</button>"></iframe>
  <div id="widget"></div>
  <section role="region" aria-label="Review changes" style="margin-top: 1100px">
    <button id="save" disabled>Save</button><output></output>
  </section>
  <script>
    const widget = document.querySelector('#widget').attachShadow({ mode: 'open' });
    const shadowButton = document.createElement('button');
    shadowButton.textContent = 'Shadow control';
    widget.append(shadowButton);
    const heading = document.querySelector('h1');
    const editor = document.querySelector('[contenteditable]');
    document.querySelector('#ref-click').onclick = e => { if (e.isTrusted) heading.textContent = 'Reference reached'; };
    editor.onclick = e => { if (e.isTrusted) heading.textContent = 'Editor reached'; };
    editor.oninput = () => heading.textContent = 'Editor value: ' + editor.textContent;
    widget.querySelector('button').addEventListener('mouseenter', () => document.querySelector('h1').textContent = 'Shadow hover reached');
    document.querySelector('#export-blob').onclick = () => {
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob(['blob fixture'], { type: 'text/plain' }));
      link.download = 'fixture-blob.txt';
      link.click();
    };
    document.querySelector('#prepare').onclick = () => {
      const save = document.querySelector('#save');
      save.disabled = true;
      setTimeout(() => save.disabled = false, 1000);
    };
    document.querySelector('#save').onclick = event => {
      if (!event.isTrusted) return;
      const output = document.querySelector('output');
      output.textContent += 'Saved ' + document.querySelector('[data-testid=account]').value + ' ' + document.querySelector('select').value + ' ' + document.querySelector('[type=checkbox]').checked;
    };
    document.querySelector('#prepare').ondblclick = () => document.querySelector('h1').textContent = 'Double click reached';
    document.querySelector('[data-testid=account]').addEventListener('keydown', e => {
      if (e.key === 'Enter') document.querySelector('h1').textContent = 'Enter reached';
    });
  </script>`;

async function checkBrowserPlaywright(tool, share, revoke, checkDownload) {
  const role = (role, name, extra = {}) => ({ by: 'role', role, name, ...extra });
  const call = (operation, locator, fields) => ({ action: 'locator', operation, locator, ...fields });
  async function ok(args) {
    const response = await tool(args);
    assert.equal(response.isError, false, JSON.stringify(response.content));
    if (args.action !== 'click') return JSON.parse(response.content[0].text);
  }
  async function bad(args, match) {
    const response = await tool(args);
    assert.equal(response.isError, true, JSON.stringify(response.content));
    assert.match(response.content[0].text, match);
  }
  async function heading(name) {
    assert.deepEqual(await ok(call('count', [role('heading', name)])), { count: 1 });
  }
  await bad({ action: 'aria-snapshot' }, /Share a Browser/);
  await share();
  const tree = JSON.stringify(await ok({ action: 'aria-snapshot' }));
  assert.match(tree, /Playwright fixture/);
  assert.match(tree, /Account name/);
  assert.doesNotMatch(tree, /PASSWORD-FIXTURE-ONLY|Private password fixture|localhost:1|Inside a frame/);
  const page = await ok({ action: 'snapshot' });
  await ok({ action: 'click', ref: page.controls.find(node => node.label === 'Check reference').ref });
  await heading('Reference reached');
  const editor = [{ by: 'css', text: '[contenteditable=true][role=textbox]' }];
  await ok(call('click', editor));
  await heading('Editor reached');
  await ok(call('fill', editor, { text: 'Local draft' }));
  await heading('Editor value: Local draft');
  assert.deepEqual(await ok(call('count', [role('button', 'Duplicate')])), { count: 2 });
  await bad(call('click', [role('button', 'Duplicate')]), /matched several/);
  assert.deepEqual(await ok(call('count', [role('button', 'Duplicate', { nth: 1 })])), { count: 1 });
  assert.deepEqual(await ok(call('count', [{ by: 'css', text: 'input[type=password]' }])), { count: 0 });
  assert.deepEqual(await ok(call('count', [role('button', 'Inside a frame')])), { count: 0 });
  await bad(call('click', [role('link', 'Outside origin')]), /leaves the shared origin/);
  await ok(call('fill', [{ by: 'label', text: 'Account name' }], { text: 'Alex' }));
  await ok(call('press', [{ by: 'placeholder', text: 'Account placeholder' }], { key: 'Enter' }));
  await heading('Enter reached');
  await ok(call('hover', [role('button', 'Shadow control')]));
  await heading('Shadow hover reached');
  await ok(call('dblclick', [role('button', 'Prepare')]));
  await heading('Double click reached');
  await ok(call('fill', [{ by: 'test-id', text: 'account' }], { text: 'Jordan' }));
  const checkbox = [role('checkbox', 'Notify')];
  await ok(call('check', checkbox));
  assert.equal((await ok(call('check', checkbox))).already, true);
  await ok(call('select', [role('combobox', 'Region')], { option: { label: 'North America' } }));
  const review = [role('region', 'Review changes')];
  const save = [...review, role('button', 'Save')];
  assert.deepEqual(await ok(call('wait', save, { state: 'enabled' })), { matched: 'enabled' });
  await ok(call('click', [role('button', 'Prepare')]));
  await ok(call('click', save));
  const result = JSON.stringify(await ok({ action: 'aria-snapshot', locator: review }));
  assert.match(result, /Saved Jordan na true/);
  assert.doesNotMatch(result, /Saved Jordan na trueSaved/);
  await ok(call('click', [role('link', 'Export HTTP')]));
  await checkDownload('fixture-http.txt', 'http fixture');
  await ok(call('click', [role('button', 'Export from page')]));
  await checkDownload('fixture-blob.txt', 'blob fixture');
  await revoke();
  await bad({ action: 'aria-snapshot' }, /Share a Browser/);
  await bad(call('click', save), /Share a Browser/);
}

module.exports = { checkBrowserPlaywright, playwrightPage };
