const assert = require('node:assert/strict');

const actionsPage = `<!doctype html><meta charset="utf-8"><title>Browser actions fixture</title>
  <style>
    html, #panel { scroll-behavior: smooth; }
    #panel { width: 210px; height: 100px; overflow: auto; }
    #panel > div { width: 1000px; height: 1400px; }
    #not-panel { width: 100px; height: 20px; overflow: hidden; }
    #not-panel > div { height: 200px; }
    #hover-note { display: none; position: absolute; top: 0; left: 0; }
    #hover:hover + #hover-note { display: inline; }
    #hover-stack { position: relative; display: inline-block; width: 160px; height: 32px; }
    #hover-stack > button { position: absolute; inset: 0; }
    html:has([data-workspace-pi-pointer="hover"]) #requested { display: none; }
    #modal-panel { width: 160px; height: 55px; overflow-y: auto; }
    #modal-panel > div { height: 300px; }
    #frame-control { position: relative; width: 180px; height: 48px; }
    #closed-host { position: absolute; inset: 0; }
    #offscreen { display: block; margin-top: 2200px; }
  </style>
  <h1>Browser actions</h1>
  <button id="hover"><span id="hover-host">Preview details</span></button><span id="hover-note">Hover revealed details</span>
  <span id="hover-stack"><button id="underneath">Underlying hover target</button><button id="requested">Requested hover target</button></span>
  <button id="frame-control" aria-label="Frame overlay target"><span id="closed-host"></span></button>
  <dialog id="later" aria-label="Topmost dialog"><button>Topmost control</button></dialog>
  <dialog id="modal" aria-label="Modal settings">
    <label>Modal preset <select id="modal-preset"><option value="one">One</option><option value="two">Two</option></select></label>
    <div id="modal-panel" aria-label="Modal results"><div>Modal panel contents</div></div>
  </dialog>
  <form aria-label="Preferences">
    <label>Preset <select name="preset" id="preset">
      <option value="standard">Standard</option>
      <option value="">Empty preset</option>
      <option value=" spaced ">Spaced preset</option>
      <option value="archived" disabled>Archived</option>
      <optgroup label="Locked" disabled><option value="locked">Locked</option><option value="review">Locked duplicate</option></optgroup>
      <optgroup label="Available"><option value="review">Review</option></optgroup>
      <option hidden value="hidden">Hidden</option>
      <option value="duplicate">First duplicate</option><option value="duplicate">Second duplicate</option>
    </select></label>
    <select multiple aria-label="Multiple presets"><option value="multi">Multi</option></select>
    <select disabled aria-label="Disabled select"><option value="locked">Locked</option></select>
    ${Array.from({ length: 4 }, (_, index) => `<select aria-label="Option limit ${index + 1}">
      <option value="${'x'.repeat(161)}" label="Long value"></option>
      ${Array.from({ length: 25 }, (_, option) => `<option value="option-${option}">Option ${option}</option>`).join('')}
    </select>`).join('')}
    <input type="password" aria-label="Protected password"><input type="file" aria-label="Protected file">
    <div id="panel" aria-label="Results panel"><div>Panel contents</div></div>
    <div id="not-panel" aria-label="Clipped contents"><div>Clipped contents</div></div>
    <button type="submit">Save settings</button><output></output>
  </form>
  <button id="offscreen">Below the fold</button>
  <script>
    window.fixture = { enters: 0, clicks: 0, frameHovers: 0, events: [], hoverStack: [] };
    for (const id of ['underneath', 'requested']) document.getElementById(id).onpointerenter = e => {
      if (e.isTrusted) fixture.hoverStack.push([id, !!document.querySelector('[data-workspace-pi-pointer="hover"]')]);
    };
    const hover = document.querySelector('#hover');
    document.querySelector('#hover-host').attachShadow({ mode: 'open' }).innerHTML = '<span><slot></slot></span>';
    hover.onpointerenter = e => { if (e.isTrusted) fixture.enters++; };
    hover.onclick = () => fixture.clicks++;
    const form = document.querySelector('form');
    for (const type of ['input', 'change']) form.addEventListener(type, e => fixture.events.push([e.type, e.target.value, e.bubbles, e.composed, e.isTrusted]));
    form.onsubmit = e => {
      e.preventDefault();
      form.querySelector('output').textContent = 'Saved ' + new FormData(form).get('preset');
    };
    window.addEventListener('message', e => {
      if (e.data === 'action-frame-hovered') fixture.frameHovers++;
    });
    window.overlayFrame = () => {
      const host = document.querySelector('#closed-host');
      const frame = document.createElement('iframe');
      frame.style.cssText = 'width:100%;height:100%;border:0';
      frame.src = 'http://localhost:' + location.port + '/action-frame';
      host.attachShadow({ mode: 'closed' }).append(frame);
    };
  </script>`;

const actionFramePage = `<!doctype html><style>body { margin: 0; } button { width: 100%; height: 46px; }</style>
  <button onpointerenter="parent.postMessage('action-frame-hovered', '*')">Foreign frame control</button>
  <script>parent.postMessage('action-frame-ready', '*');</script>`;
const modalFramePage = `<!doctype html><dialog><button>Same-origin iframe modal control</button></dialog>
  <script>document.querySelector('dialog').showModal();</script>`;

async function checkBrowserActions({ origin, tool, evaluateGuest, beforeDomActionInRenderer, stopSharing }) {
  const good = async args => {
    const reply = await tool(args);
    assert.equal(reply.isError, false, JSON.stringify(reply.content));
    return reply.content;
  };
  const bad = async (args, error) => {
    const reply = await tool(args);
    assert.equal(reply.isError, true, JSON.stringify(reply.content));
    assert.match(reply.content[0].text, error);
  };
  const snapshot = async (scope) => JSON.parse((await good({ action: 'snapshot', scope }))[0].text);
  const control = (page, label) => {
    const node = page.controls.find(item => item.label === label);
    assert.ok(node, `Missing control: ${label}`);
    return node;
  };
  const positions = () => evaluateGuest(`(() => {
    const { scrollLeft, scrollTop } = document.querySelector('#panel');
    return [window.scrollY, scrollLeft, scrollTop];
  })()`);
  const stale = /stale or unavailable/;
  const first = await snapshot();
  assert.deepEqual(control(first, 'Preset').availableOptions, [
    { label: 'Standard', value: 'standard' }, { label: 'Empty preset', value: '' },
    { label: 'Spaced preset', value: ' spaced ' }, { label: 'Review', value: 'review' },
  ]);
  assert.equal(control(first, 'Multiple presets').availableOptions, undefined);
  const limits = Array.from({ length: 4 }, (_, index) => control(first, `Option limit ${index + 1}`).availableOptions);
  assert.deepEqual(limits.map(options => options?.length), [20, 20, 16, undefined]);
  assert.deepEqual(limits[0].map(({ value }) => value), Array.from({ length: 20 }, (_, index) => `option-${index}`));
  assert.deepEqual(first.scrollRegions.map(({ label, axes }) => ({ label, axes })), [{ label: 'Results panel', axes: ['horizontal', 'vertical'] }]);
  assert.ok(!first.controls.some(({ label }) => /Results panel|Disabled select|Protected (password|file)/.test(label)));
  const page = await snapshot({ type: 'form', name: 'Preferences' });
  const panel = page.scrollRegions[0].ref;
  const hover = { action: 'hover', ref: control(first, 'Preview details').ref };
  await bad(hover, stale);
  await bad({ action: 'scroll', direction: 'down', ref: first.scrollRegions[0].ref }, stale);
  await bad({ action: 'select', ref: control(first, 'Preset').ref, value: 'review' }, stale);
  await bad({ ...hover, ref: panel }, stale);
  await bad({ action: 'scroll', direction: 'down', ref: control(page, 'Save settings').ref }, /scroll region is stale or unavailable/);

  const [, shot] = await good({ action: 'screenshot' });
  const { screenshotId } = JSON.parse(shot.text);
  assert.deepEqual(await positions(), [0, 0, 0]);
  await good({ action: 'scroll', direction: 'down', pixels: 135 });
  assert.deepEqual(await positions(), [135, 0, 0]);
  await bad({ action: 'click-point', screenshotId, x: 0, y: 0 }, /screenshot is stale/);
  await good({ action: 'scroll', direction: 'up', pixels: 135 });
  await good({ action: 'scroll', direction: 'down', ref: panel });
  await good({ action: 'scroll', direction: 'right', pixels: 45, ref: panel });
  assert.deepEqual(await positions(), [0, 45, 600]);
  await good({ action: 'scroll', direction: 'left', pixels: 45, ref: panel });
  await good({ action: 'scroll', direction: 'up', pixels: 1200, ref: panel });
  assert.match((await good({ action: 'scroll', direction: 'up', ref: panel }))[0].text, /No scroll movement/);
  assert.deepEqual(await positions(), [0, 0, 0]);

  const scrollPanel = { action: 'scroll', direction: 'down', pixels: 45, ref: panel };
  const hitPanelCenter = `(() => {
    const { x, y, width, height } = document.querySelector('#panel').getBoundingClientRect();
    return document.elementFromPoint(x + width / 2, y + height / 2)?.id;
  })()`;
  await evaluateGuest(`(() => {
    const overlay = document.createElement('div');
    overlay.id = 'panel-cover';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:9999;background:#0008';
    document.body.append(overlay);
  })()`);
  assert.equal(await evaluateGuest(hitPanelCenter), 'panel-cover');
  await bad(scrollPanel, /not reachable in the active page/);
  assert.deepEqual(await positions(), [0, 0, 0], 'A covered panel cannot be scrolled by an older ref');
  await good({ action: 'scroll', direction: 'down', pixels: 45 });
  assert.deepEqual(await positions(), [45, 0, 0], 'A non-modal CSS overlay does not lock the viewport');
  await good({ action: 'scroll', direction: 'up', pixels: 45 });
  await evaluateGuest("document.querySelector('#panel-cover').remove()");
  await good(scrollPanel);
  assert.deepEqual(await positions(), [0, 0, 45], 'The same ref works when the cover is removed');
  await good({ ...scrollPanel, direction: 'up' });

  await evaluateGuest(`new Promise((resolve, reject) => {
    const panel = document.querySelector('#panel');
    panel.style.position = 'relative';
    const frameHost = document.createElement('div');
    frameHost.id = 'panel-frame-host';
    frameHost.style.cssText = 'position:absolute;inset:0';
    const frame = document.createElement('iframe');
    frame.style.cssText = 'display:block;width:100%;height:100%;border:0';
    frame.onload = () => frame.contentDocument?.querySelector('button') ? resolve() : reject(new Error('Missing iframe fixture'));
    frame.src = '/action-frame';
    frameHost.attachShadow({ mode: 'closed' }).append(frame);
    panel.append(frameHost);
  })`);
  assert.equal(await evaluateGuest(hitPanelCenter), 'panel-frame-host', 'The main-document hit is retargeted to the iframe host');
  await bad(scrollPanel, /not reachable in the active page/);
  assert.deepEqual(await positions(), [0, 0, 0]);
  await evaluateGuest("document.querySelector('#panel-frame-host').remove(); document.querySelector('#panel').style.position = ''");

  await evaluateGuest("document.querySelector('#panel').inert = true; document.documentElement.style.overflow = 'hidden'");
  await bad({ action: 'scroll', direction: 'down', ref: panel }, stale);
  await bad({ action: 'scroll', direction: 'down' }, /does not allow viewport scrolling/);
  await evaluateGuest("document.querySelector('#panel').inert = false; document.documentElement.style.overflow = ''");

  await evaluateGuest(`(async () => {
    const container = document.createElement('section');
    container.id = 'media-panels';
    container.style.cssText = 'position:absolute;left:8px;top:8px;z-index:5;background:white';
    container.innerHTML = \`
      <div aria-label="Image panel"><img width="1000" height="1000" alt="" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"></div>
      <div aria-label="Canvas panel"><canvas width="1000" height="1000"></canvas></div>
      <div aria-label="SVG panel"><svg width="1000" height="1000"><rect width="1000" height="1000" fill="blue" /></svg></div>
    \`;
    for (const panel of container.children) panel.style.cssText = 'width:200px;height:75px;overflow:auto';
    document.body.append(container);
    await container.querySelector('img').decode();
    container.querySelector('canvas').getContext('2d').fillRect(0, 0, 1000, 1000);
  })()`);
  const media = await snapshot();
  const mediaPanels = ['Image panel', 'Canvas panel', 'SVG panel'].map(label => {
    const entry = media.scrollRegions.find(region => region.label === label);
    assert.deepEqual(entry?.axes, ['horizontal', 'vertical'], `Both axes overflow in ${label}`);
    return { action: 'scroll', direction: 'down', pixels: 45, ref: entry.ref };
  });
  const mediaOffsets = () => evaluateGuest("Array.from(document.querySelector('#media-panels').children, panel => panel.scrollTop)");
  assert.deepEqual(await evaluateGuest(`Array.from(document.querySelector('#media-panels').children, panel => {
    const { x, y, width, height } = panel.getBoundingClientRect();
    return document.elementFromPoint(x + width / 2, y + height / 2)?.localName;
  })`), ['img', 'canvas', 'rect'], 'The real hits are on the media, not their HTML parents');
  await evaluateGuest(`(() => {
    const cover = document.createElement('div');
    cover.id = 'media-panels-cover';
    cover.style.cssText = 'position:fixed;inset:0;z-index:9999;background:#0008';
    document.body.append(cover);
  })()`);
  for (const args of mediaPanels) await bad(args, /not reachable in the active page/);
  assert.deepEqual(await mediaOffsets(), [0, 0, 0]);
  await evaluateGuest("document.querySelector('#media-panels-cover').remove()");
  for (const args of mediaPanels) await good(args);
  assert.deepEqual(await mediaOffsets(), [45, 45, 45], 'The same refs scroll all three media panels once uncovered');
  await evaluateGuest("document.querySelector('#media-panels').remove()");

  const current = await snapshot();
  await bad({ ...hover, ref: control(current, 'Below the fold').ref }, /covered or outside the viewport/);
  await good({ ...hover, ref: control(current, 'Preview details').ref });
  assert.deepEqual(await evaluateGuest(`[
    document.querySelector('#hover').matches(':hover'), fixture.enters, fixture.clicks,
    document.activeElement.id, window.scrollY
  ]`), [true, 1, 0, '', 0]);
  const revealed = await snapshot();
  assert.match(revealed.text, /Hover revealed details/);
  await evaluateGuest(`new Promise(resolve => {
    const poll = () => document.querySelector('[data-workspace-pi-pointer="hover"]') ? requestAnimationFrame(poll) : resolve();
    poll();
  })`);
  const hoverStack = await snapshot();
  const requested = { action: 'hover', ref: control(hoverStack, 'Requested hover target').ref };
  await evaluateGuest("document.querySelector('#preset').focus({ preventScroll: true })");
  await good(requested);
  const hoverOutcome = await evaluateGuest(`({
    events: fixture.hoverStack, focus: document.activeElement.id,
    marker: document.querySelector('[data-workspace-pi-pointer="hover"]')?.dataset.workspacePiPointer,
    requestedHidden: getComputedStyle(document.querySelector('#requested')).display === 'none'
  })`);
  assert.deepEqual(hoverOutcome.events[0], ['requested', false], 'Trusted pointerenter reaches the requested button before adding the marker');
  assert.ok(!hoverOutcome.events.some(([id, marked]) => id === 'underneath' && !marked));
  assert.equal(hoverOutcome.focus, 'preset');
  assert.equal(hoverOutcome.marker, 'hover');
  assert.equal(hoverOutcome.requestedHidden, true, 'A marker now changes which button is under the pointer');
  await evaluateGuest(`new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Foreign iframe fixture did not load')), 2500);
    window.addEventListener('message', function loaded(e) {
      if (e.data !== 'action-frame-ready') return;
      window.removeEventListener('message', loaded);
      clearTimeout(timer);
      resolve(e.origin);
    });
    overlayFrame();
  })`).then(frameOrigin => assert.equal(frameOrigin, origin.replace('127.0.0.1', 'localhost')));
  await bad({ ...hover, ref: control(hoverStack, 'Frame overlay target').ref }, /not an embedded frame/);
  assert.equal(await evaluateGuest('fixture.frameHovers'), 0);
  assert.doesNotMatch((await snapshot()).text, /Foreign frame control/);

  const editing = await snapshot({ type: 'form', name: 'Preferences' });
  const preset = control(editing, 'Preset');
  assert.deepEqual(preset.selectedOptions, [{ label: 'Standard', value: 'standard' }]);
  const select = { action: 'select', ref: preset.ref };
  for (const value of ['archived', 'locked', 'hidden', 'Review', 'spaced']) await bad({ ...select, value }, /No enabled option/);
  await bad({ ...select, value: 'duplicate' }, /More than one enabled option/);
  await bad({ ...select, value: 'multi', ref: control(editing, 'Multiple presets').ref }, /does not support multiple-selection/);
  await evaluateGuest("document.querySelector('#preset').style.opacity = '0'");
  await bad({ ...select, value: 'review' }, /select is unavailable/);
  await evaluateGuest("document.querySelector('#preset').style.opacity = ''");
  assert.deepEqual(await evaluateGuest('fixture.events'), []);
  for (const value of ['', ' spaced ', 'review']) await good({ ...select, value });
  assert.match((await good({ ...select, value: 'review' }))[0].text, /already selected/);
  assert.deepEqual(await evaluateGuest('fixture.events'), ['', ' spaced ', 'review'].flatMap(value => [
    ['input', value, true, true, false], ['change', value, true, false, false],
  ]));
  assert.equal(await evaluateGuest("document.querySelector('output').textContent"), '', 'Selecting does not submit the form');
  const selected = await snapshot({ type: 'form', name: 'Preferences' });
  assert.deepEqual(control(selected, 'Preset').selectedOptions, [{ label: 'Review', value: 'review' }]);
  await good({ action: 'click', ref: control(selected, 'Save settings').ref });
  assert.match((await snapshot()).text, /Saved review/);

  await evaluateGuest(`new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.id = 'same-origin-frame';
    frame.style.cssText = 'position:absolute;top:800px;left:5px';
    frame.onload = () => frame.contentDocument?.querySelector('dialog:modal') ? resolve() : reject(new Error('The frame has no active modal'));
    frame.src = '/modal-frame';
    document.body.append(frame);
  })`);
  const frameOpen = await snapshot();
  assert.doesNotMatch(JSON.stringify(frameOpen), /Same-origin iframe modal control/);
  const framePreset = control(frameOpen, 'Preset');
  await good({ action: 'select', ref: framePreset.ref, value: 'standard' });
  assert.equal(await evaluateGuest("document.querySelector('#preset').value"), 'standard');
  await good({ action: 'select', ref: framePreset.ref, value: 'review' });
  const viewportBefore = await evaluateGuest('scrollY');
  await good({ action: 'scroll', direction: 'down', pixels: 90 });
  assert.equal(await evaluateGuest('scrollY'), viewportBefore + 90);
  await good({ action: 'scroll', direction: 'up', pixels: 90 });
  const ready = (label, timeoutMs) => ({ action: 'wait', timeoutMs, until: { kind: 'control-ready', label } });
  await good(ready('Preset', 4000));
  await evaluateGuest("document.querySelector('#same-origin-frame').remove()");

  await evaluateGuest("document.querySelector('#modal').show()");
  const modeless = await snapshot();
  assert.ok(control(modeless, 'Preset').ref, 'A merely open or modeless dialog does not block the page');
  const preSelect = { action: 'select', ref: control(modeless, 'Preset').ref, value: 'standard' };
  const prePanel = { action: 'scroll', direction: 'down', ref: modeless.scrollRegions.find(item => item.label === 'Results panel').ref };
  await evaluateGuest("const modal = document.querySelector('#modal'); modal.close(); modal.showModal()");
  const beforeDeniedScroll = await positions();
  await bad(preSelect, /select is unavailable/);
  await bad(prePanel, stale);
  await bad({ action: 'scroll', direction: 'down' }, /modal dialog is active/);
  assert.deepEqual(await positions(), beforeDeniedScroll);
  await bad(ready('Preset', 350), /timed out/);
  await good(ready('Modal preset', 4000));
  const active = await snapshot();
  assert.deepEqual(active.controls.map(({ label }) => label), ['Modal preset']);
  assert.deepEqual(active.scrollRegions.map(({ label }) => label), ['Modal results']);
  assert.match(active.text, /Panel contents/, 'Modal protection does not change the ordinary text-read boundary');
  const hiddenBackground = await snapshot({ type: 'form', name: 'Preferences' });
  assert.deepEqual(hiddenBackground.controls, []);
  assert.equal(hiddenBackground.scrollRegions, undefined);
  assert.match(hiddenBackground.text, /Saved review/);
  const dialogScope = { type: 'dialog', name: 'Modal settings' };
  const inModal = await snapshot(dialogScope);
  assert.deepEqual(control(inModal, 'Modal preset').availableOptions.map(({ value }) => value), ['one', 'two']);
  await good({ action: 'select', ref: control(inModal, 'Modal preset').ref, value: 'two' });
  await good({ action: 'scroll', direction: 'down', pixels: 50, ref: inModal.scrollRegions[0].ref });
  assert.equal(await evaluateGuest("document.querySelector('#modal-panel').scrollTop"), 50);
  const selectedModal = await snapshot(dialogScope);
  assert.equal(control(selectedModal, 'Modal preset').selectedOptions[0].value, 'two');
  const selectModal = { action: 'select', ref: control(selectedModal, 'Modal preset').ref, value: 'one' };
  const ambiguous = /Multiple or changing modal dialogs/;
  await beforeDomActionInRenderer('select', "document.querySelector('#later').showModal()");
  await bad(selectModal, ambiguous); // The host saw only one modal; the renderer now sees two.
  assert.equal(await evaluateGuest("document.querySelector('#modal-preset').value"), 'two');
  await evaluateGuest("document.querySelector('#later').close()");
  await evaluateGuest(`(() => {
    const first = document.querySelector('#modal');
    const later = document.querySelector('#later');
    later.showModal();
    first.close(); first.showModal(); // The referenced select is initially in the topmost of two dialogs.
    window.modalRace = { before: document.activeElement.closest('dialog').id, after: null, events: 0 };
    for (const type of ['input', 'change']) document.querySelector('#modal-preset').addEventListener(type, () => modalRace.events++);
  })()`);
  await beforeDomActionInRenderer('select', `(() => {
    const later = document.querySelector('#later');
    later.close(); later.showModal(); // Keep the same two :modal nodes, but reverse their order before the action.
    modalRace.after = document.activeElement.closest('dialog').id;
  })()`);
  await bad(selectModal, ambiguous);
  assert.deepEqual(await evaluateGuest('modalRace'), { before: 'modal', after: 'later', events: 0 });
  assert.equal(await evaluateGuest("document.querySelector('#modal-preset').value"), 'two', 'The covered select was never modified');
  const stacked = await snapshot();
  assert.deepEqual(stacked.controls, [], 'Do not issue interactive refs when dialogs are stacked');
  assert.equal(stacked.scrollRegions, undefined);
  assert.match(stacked.text, /Topmost control/, 'Reading is still allowed');
  await bad({ action: 'scroll', direction: 'down' }, ambiguous);
  await bad(ready('Topmost control', 350), /timed out/);
  await evaluateGuest("document.querySelector('#later').close(); document.querySelector('#modal').close()");
  await evaluateGuest(`(() => {
    const host = document.createElement('div');
    document.querySelector('#panel > div').append(host);
    const shadow = host.attachShadow({ mode: 'closed' });
    shadow.innerHTML = '<style>dialog::backdrop { pointer-events:none; }</style><dialog><button>Shadow dialog</button></dialog>';
    const modal = shadow.querySelector('dialog');
    window.readShadowActionState = () => {
      const panel = document.querySelector('#panel');
      return { active: modal.matches(':modal'), viewport: scrollY, panel: panel.scrollTop,
        value: document.querySelector('#preset').value, events: fixture.events.length };
    };
    window.openShadowModal = () => {
      modal.showModal();
      window.beforeLateShadowAction = readShadowActionState();
    };
    window.closeShadowModal = () => modal.close();
    window.removeShadowModal = () => { modal.close(); host.remove(); };
  })()`);
  const beforeShadow = await snapshot();
  const shadowSelect = { ...preSelect, ref: control(beforeShadow, 'Preset').ref };
  const shadowPanel = { ...prePanel, pixels: 75, ref: beforeShadow.scrollRegions.find(item => item.label === 'Results panel').ref };
  const shadowViewport = { action: 'scroll', direction: 'down', pixels: 75 };
  for (const args of [shadowSelect, shadowPanel, shadowViewport]) {
    await evaluateGuest("window.scrollTo({top:0, behavior:'instant'}); document.querySelector('#panel').scrollTo({top:0, behavior:'instant'}); window.beforeLateShadowAction = null");
    await beforeDomActionInRenderer(args.action, 'openShadowModal()');
    await bad(args, /not reachable in the active page/);
    const stateAtAttempt = await evaluateGuest('beforeLateShadowAction');
    assert.equal(stateAtAttempt?.active, true, 'The closed-shadow modal opens after the CDP guard but before the renderer action');
    assert.deepEqual(await evaluateGuest('readShadowActionState()'), stateAtAttempt, 'No selection, input event or scroll occurs in inert background');
    await evaluateGuest('closeShadowModal()');
  }
  await evaluateGuest('openShadowModal()');
  await bad(shadowSelect, /select is unavailable/);
  await bad({ action: 'scroll', direction: 'down' }, /modal dialog is active/);
  assert.deepEqual((await snapshot()).controls, []);
  await evaluateGuest('removeShadowModal()');

  await evaluateGuest(`document.body.style.cssText = 'height:100px;overflow-y:auto';
    document.body.setAttribute('aria-label', 'Fixture body');
    window.scrollTo({top: 0, behavior: 'instant'});`);
  assert.ok(!(await snapshot()).scrollRegions.some(region => region.label === 'Fixture body'), 'Overflow delegated to the viewport is not a panel');
  await good({ action: 'scroll', direction: 'down', pixels: 90 });
  assert.deepEqual(await evaluateGuest('[scrollY, document.body.scrollTop]'), [90, 0]);
  await good({ action: 'scroll', direction: 'up', pixels: 90 });
  await evaluateGuest("document.documentElement.style.overflowX = 'clip'");
  const bodyPanel = (await snapshot()).scrollRegions.find(region => region.label === 'Fixture body');
  assert.deepEqual(bodyPanel?.axes, ['vertical']);
  await good({ action: 'scroll', direction: 'down', pixels: 90, ref: bodyPanel.ref });
  assert.deepEqual(await evaluateGuest('[scrollY, document.body.scrollTop]'), [0, 90], 'Root stops propagation even when only one axis is non-visible');
  await evaluateGuest("document.documentElement.style.overflowX = ''; document.body.style.cssText = 'height:2600px;overflow:hidden;contain:layout'");
  assert.ok(!(await snapshot()).scrollRegions.some(region => region.label === 'Fixture body'));
  const bodyBeforeViewportScroll = await evaluateGuest('document.body.scrollTop');
  await good({ action: 'scroll', direction: 'down', pixels: 90 });
  assert.deepEqual(await evaluateGuest('[scrollY, document.body.scrollTop]'), [90, bodyBeforeViewportScroll], 'Contained body overflow does not block the viewport');

  await bad({ action: 'open', url: `${origin.replace('127.0.0.1', 'localhost')}/actions` }, /only open URLs on the shared origin/);
  await good({ action: 'open', url: `${origin}/widgets` });
  await bad({ ...select, value: 'review' }, stale);
  const widgets = await snapshot();
  for (const label of ['Tom Select PACS', 'Slim Select PACS']) {
    const combo = control(widgets, label);
    assert.equal(combo.type, 'combobox');
    assert.equal(combo.availableOptions, undefined);
    assert.equal(widgets.controls.filter(item => item.label === label).length, 1, 'No ref for the hidden native backing select');
    await bad({ action: 'select', ref: combo.ref, value: 'pacs-skamed' }, /native select control, not a custom dropdown/);
  }
  await stopSharing();
  await bad({ action: 'scroll', direction: 'down' }, /Share a Browser/);
  await bad({ ...hover, ref: control(widgets, 'Native PACS').ref }, /Share a Browser/);
  await bad({ action: 'select', ref: control(widgets, 'Native PACS').ref, value: 'local' }, /Share a Browser/);
}

module.exports = { actionsPage, actionFramePage, modalFramePage, checkBrowserActions };
