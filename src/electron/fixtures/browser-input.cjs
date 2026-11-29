const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const path = require('node:path');

const widgets = `<!doctype html><meta charset="utf-8"><title>Browser input fixture</title>
  <link rel="stylesheet" href="/tom.css"><link rel="stylesheet" href="/slim.css">
  <style>body { margin: 16px; } #pixel { width: 180px; padding: 16px; background: skyblue; }</style>
  <label for="tom">Tom Select PACS</label><select id="tom">
    <option value="local">Local PACS</option><option value="pacs-skamed">PACS Skamed</option>
    <option value="archived" disabled>Archived PACS</option><option value="remote">Remote PACS</option>
  </select>
  <label for="slim">Slim Select PACS</label><select id="slim">
    <option value="local">Local PACS</option><option value="pacs-skamed">PACS Skamed</option><option value="archived" disabled>Archived PACS</option>
  </select>
  <label for="native">Native PACS</label><select id="native"><option value="local">Local PACS</option></select>
  <div id="pixel" onclick="document.querySelector('output').textContent = 'Pixel clicked'">No semantic role</div>
  <output></output><br><a id="external" href="https://preview.example.test/blocked"><span>External link</span></a><br>
  <iframe id="embedded" src="/embedded" height="64"></iframe><div id="closed" style="width:180px;height:64px"></div>
  <script src="/tom.js"></script><script src="/slim.js"></script>
  <script>
    new TomSelect('#tom'); new SlimSelect({ select: '#slim' });
    document.querySelector('#closed').attachShadow({ mode: 'closed' }).innerHTML = '<iframe src="/embedded" width="100%" height="64"></iframe>';
  </script>`;

async function browserInputRoutes() {
  const entries = await Promise.all([
    ['/tom.css', 'tom-select/dist/css/tom-select.css', 'text/css'],
    ['/tom.js', 'tom-select/dist/js/tom-select.complete.min.js', 'text/javascript'],
    ['/slim.css', 'slim-select/dist/slimselect.css', 'text/css'],
    ['/slim.js', 'slim-select/dist/slimselect.iife.js', 'text/javascript'],
  ].map(async ([url, file, mime]) => [url, { mime, body: await readFile(path.join(__dirname, '../../../node_modules', file)) }]));
  const mime = 'text/html; charset=utf-8';
  return new Map([...entries, ['/widgets', { mime, body: widgets }], ['/embedded', { mime, body: '<button>Embedded button</button>' }]]);
}

async function checkBrowserInputs({ origin, tool, evaluateGuest }) {
  const browserTool = async (args) => {
    const result = await tool(args);
    assert.equal(result.isError, false, JSON.stringify(result.content));
    return result.content;
  };
  const getControls = async () => JSON.parse((await browserTool({ action: 'snapshot' }))[0].text).controls;
  const settleAnimations = () => evaluateGuest(`new Promise(resolve => requestAnimationFrame(() => {
    Promise.allSettled(document.getAnimations().map(animation => animation.finished)).then(() => resolve(null));
  }))`);
  const waitForControls = async (predicate) => {
    const deadline = Date.now() + 3000;
    let items;
    do {
      items = await getControls();
      if (predicate(items)) return items;
    } while (Date.now() < deadline);
    assert.fail(`Browser controls did not reach the expected state: ${JSON.stringify(items)}`);
  };
  const byLabel = (items, label, type) => {
    const node = items.find(item => item.label === label && (!type || item.type === type));
    assert.ok(node, `Missing ${type ?? 'control'}: ${label} in ${JSON.stringify(items)}`);
    return node;
  };
  const localPacs = [{ label: 'Local PACS', value: 'local' }];
  const skamedPacs = [{ label: 'PACS Skamed', value: 'pacs-skamed' }];
  await browserTool({ action: 'open', url: `${origin}/widgets` });
  let items = await getControls();
  assert.deepEqual(byLabel(items, 'Native PACS', 'select').selectedOptions, localPacs);
  let tom = byLabel(items, 'Tom Select PACS', 'combobox');
  assert.deepEqual(tom.selectedOptions, localPacs);
  assert.equal(tom.expanded, false);
  assert.ok(!items.some(item => item.type === 'option'), 'Closed custom options have no ref');
  await browserTool({ action: 'fill', ref: tom.ref, text: 'Skamed' });
  items = await waitForControls(items => items.some(item => item.type === 'option' && item.label === 'PACS Skamed' && item.active));
  tom = byLabel(items, 'Tom Select PACS', 'combobox');
  assert.deepEqual(tom.selectedOptions, localPacs, 'Search text is not a committed selection');
  assert.equal(tom.expanded, true);
  const tomOption = byLabel(items, 'PACS Skamed', 'option');
  assert.equal(tomOption.selected, undefined, 'Tom Select uses aria-selected for the highlight');
  await browserTool({ action: 'click', ref: tomOption.ref });
  items = await getControls();
  tom = byLabel(items, 'Tom Select PACS', 'combobox');
  assert.deepEqual(tom.selectedOptions, skamedPacs);
  await browserTool({ action: 'press', key: 'ArrowDown', ref: tom.ref });
  items = await getControls();
  tom = byLabel(items, 'Tom Select PACS', 'combobox');
  assert.equal(tom.focused, true);
  assert.equal(tom.expanded, true);
  assert.ok(!items.some(item => item.type === 'option' && item.label === 'Archived PACS'));
  let active = items.find(item => item.type === 'option' && item.active);
  if (active?.label === 'PACS Skamed') {
    await browserTool({ action: 'press', key: 'ArrowDown', ref: tom.ref });
    items = await getControls();
    tom = byLabel(items, 'Tom Select PACS', 'combobox');
    active = items.find(item => item.type === 'option' && item.active);
  }
  assert.ok(active);
  await browserTool({ action: 'press', key: 'Enter', ref: tom.ref });
  items = await getControls();
  tom = byLabel(items, 'Tom Select PACS', 'combobox');
  assert.equal(tom.selectedOptions[0].label, active.label);
  assert.notEqual(tom.selectedOptions[0].value, 'pacs-skamed');
  assert.equal((await tool({ action: 'press', key: 'Escape', ref: tomOption.ref })).isError, true, 'Older snapshot refs cannot send input');
  if (tom.expanded) await browserTool({ action: 'press', key: 'Escape', ref: tom.ref });

  const slim = byLabel(await getControls(), 'Slim Select PACS', 'combobox');
  assert.deepEqual(slim.selectedOptions, localPacs);
  await browserTool({ action: 'click', ref: slim.ref });
  items = await waitForControls(items => items.some(item => item.type === 'option' && item.label === 'PACS Skamed'));
  assert.equal(byLabel(items, 'Slim Select PACS', 'combobox').expanded, true);
  assert.ok(!items.some(item => item.type === 'option' && item.label === 'Archived PACS'));
  await settleAnimations();
  await browserTool({ action: 'click', ref: byLabel(items, 'PACS Skamed', 'option').ref });
  items = await waitForControls(items => {
    const combo = byLabel(items, 'Slim Select PACS', 'combobox');
    return !combo.expanded && combo.selectedOptions?.[0]?.value === 'pacs-skamed';
  });
  assert.ok(!items.some(item => item.label === 'No semantic role'));
  await settleAnimations();
  await browserTool({ action: 'click', ref: byLabel(items, 'Slim Select PACS', 'combobox').ref });
  const searchLabel = 'Search...';
  items = await waitForControls(items => items.some(item => item.label === searchLabel && item.fillable));
  await browserTool({ action: 'fill', ref: byLabel(items, searchLabel).ref, text: 'Local PACS' });
  items = await waitForControls(items => items.some(item => item.type === 'option' && item.label === 'Local PACS')
    && !items.some(item => item.type === 'option' && item.label === 'PACS Skamed'));
  assert.deepEqual(byLabel(items, 'Slim Select PACS', 'combobox').selectedOptions, skamedPacs);
  await browserTool({ action: 'press', key: 'ArrowDown', ref: byLabel(items, searchLabel).ref });
  await browserTool({ action: 'press', key: 'Enter', ref: byLabel(await getControls(), searchLabel).ref });
  await waitForControls(items => {
    const combo = byLabel(items, 'Slim Select PACS', 'combobox');
    return !combo.expanded && combo.selectedOptions?.[0]?.value === 'local';
  });

  const takeScreenshot = async () => {
    await evaluateGuest(`new Promise((resolve) => {
      function frame() {
        if (document.querySelector('[data-workspace-pi-pointer]')) requestAnimationFrame(frame);
        else resolve(null);
      }
      frame();
    })`);
    const [img, meta] = await browserTool({ action: 'screenshot' });
    assert.equal(img.mimeType, 'image/jpeg');
    const data = JSON.parse(meta.text);
    assert.ok(data.width > 0 && data.height > 0 && Math.max(data.width, data.height) <= 1200);
    return data;
  };
  const makePoint = ({ screenshotId, width, height }, selector) => evaluateGuest(`(() => {
    const { x, y, width: w, height: h } = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return { action: 'click-point', screenshotId: ${JSON.stringify(screenshotId)},
      x: Math.floor((x + w / 2) * ${width} / innerWidth), y: Math.floor((y + h / 2) * ${height} / innerHeight) };
  })()`);
  await settleAnimations();
  const moved = await makePoint(await takeScreenshot(), '#pixel');
  await evaluateGuest(`new Promise(resolve => {
    document.querySelector('#pixel').style.backgroundColor = 'orange';
    requestAnimationFrame(() => requestAnimationFrame(() => resolve(null)));
  })`);
  assert.match((await tool(moved)).content[0].text, /Take a fresh screenshot/);
  const pixel = await makePoint(await takeScreenshot(), '#pixel');
  await browserTool(pixel);
  assert.equal(await evaluateGuest("document.querySelector('output').textContent"), 'Pixel clicked');
  assert.match((await tool(pixel)).content[0].text, /stale or unavailable/);
  const externalPoint = await makePoint(await takeScreenshot(), '#external span');
  assert.match((await tool(externalPoint)).content[0].text, /outside the shared origin/);
  const iframePoint = await makePoint(await takeScreenshot(), '#embedded');
  assert.match((await tool(iframePoint)).content[0].text, /outside the available page controls/);
  const shadowFramePoint = await makePoint(await takeScreenshot(), '#closed');
  assert.match((await tool(shadowFramePoint)).content[0].text, /not an embedded frame/);
}

module.exports = { browserInputRoutes, checkBrowserInputs };
