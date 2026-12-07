const assert = require('node:assert/strict');

const formPage = `<!doctype html><meta charset="utf-8"><title>Browser form fixture</title>
  <header>Outside-only fixture text
    <span id="outside-label">fixture-external-label</span>
    <label for="external-native">fixture-external-native-label</label>
    <span id="outside-error">fixture-external-error</span>
    <span id="save-spinner">Outside duplicate spinner</span>
  </header>
  <form id="unrelated" aria-label="Other form"><button type="button">Save</button></form>
  <form id="transparent-form" style="opacity:0" aria-label="fixture-opacity-form-name">
    <button type="button" style="opacity:1" disabled aria-invalid="true" aria-label="fixture-opacity-disabled">fixture-opacity-form-text</button>
  </form>
  <form id="study-form" aria-labelledby="outside-label hidden-label study-title">
    <h1 id="study-title">Study details<span hidden>fixture-hidden-heading</span><span style="opacity:0"><b style="opacity:1">fixture-opacity-heading</b></span></h1>
    <span id="hidden-label" hidden>fixture-hidden-label</span>
    <span id="transparent-label" style="opacity:0">fixture-transparent-label</span>
    <button type="button" aria-labelledby="outside-label hidden-label transparent-label" aria-label="Local fallback">•</button>
    <span id="review-label">Review <span style="opacity:0">fixture-opacity-linked-label</span>details</span>
    <button id="linked-control" type="button" aria-labelledby="review-label">•</button>
    <button type="button">Continue<span style="opacity:0">fixture-opacity-control-text</span></button>
    <button id="save-draft" type="button" style="text-transform:uppercase">Save <span>draft</span></button>
    <button id="export-report" type="button" style="text-transform:lowercase">Export REPORT</button>
    <button id="draft-update" type="button" style="text-transform:capitalize">draft up<span>date</span></button>
    <input id="external-native" placeholder="Local placeholder">
    <label for="contents-control" style="display:contents">Real <span style="opacity:0">fixture-opacity-native-label</span>label</label>
    <input id="contents-control" placeholder="fallback">
    <label>Study name <input id="study-name" required></label>
    <label>Study code <input aria-invalid="true" aria-errormessage="code-error" id="study-code"></label>
    <span id="code-error">Use a <span style="opacity:0">fixture-opacity-validation</span>three-letter code</span>
    <span id="hidden-error" hidden>fixture-hidden-error</span>
    <input aria-label="Unlinked error" aria-invalid="true" aria-errormessage="hidden-error outside-error">
    <input id="custom-invalid" aria-label="Custom invalid" aria-describedby="hidden-error outside-error">
    <button id="password-toggle" type="button" role="combobox" aria-expanded="true" aria-controls="password-popup">Password options</button>
    <div id="password-popup" role="listbox">
      <input id="private-password" type="password" aria-label="fixture-password-label" placeholder="fixture-password-placeholder"
        name="fixture-password-name" value="fixture-password-value" aria-invalid="true" aria-errormessage="private-error">
    </div>
    <input type="password" readonly aria-label="Read-only password">
    <input type="password" aria-readonly="true" aria-label="ARIA read-only password">
    <input type="password" disabled aria-label="Disabled password">
    <div style="opacity:0"><input type="password" aria-label="Transparent password"></div>
    <input type="hidden" aria-label="Secret hidden control">
    <input id="private-file" type="file" aria-label="Secret file" aria-invalid="true"><span hidden id="private-error">fixture-private-error</span>
    <label>Archive <input id="archive" type="checkbox"></label>
    <label>Some studies <input id="some" type="checkbox"></label>
    <button type="button" role="checkbox" aria-checked="mixed">Some columns</button>
    <button id="notify" type="button" role="switch" aria-checked="false">Notify</button>
    <button id="save" type="button">Save</button>
    <button id="review" type="button" aria-label="Review" disabled>→</button>
    <span hidden id="save-spinner"></span>
    <svg hidden id="save-spinner" width="20" height="20" aria-hidden="true"><circle cx="10" cy="10" r="10"/></svg>
    <output style="text-transform:uppercase"></output><span id="notice" hidden>Saving draft</span>
  </form>
  <dialog id="help-dialog" open aria-label="Help"><p>Only in the dialog</p><button type="button">Dismiss</button></dialog>
  <dialog id="closed-dialog" aria-label="Hidden dialog">Not rendered</dialog>
  <div id="validation-limits" role="form" style="display:contents">
    <span id="repeated-error" style="display:contents">Visible test error</span>
    ${Array.from({ length: 32 }, (_, i) => `<input aria-label="Invalid ${i + 1}" aria-invalid="true" aria-errormessage="repeated-error">`).join('')}
    ${Array.from({ length: 32 }, (_, i) => `<input aria-label="Disabled invalid ${i + 1}" disabled aria-invalid="true">`).join('')}
  </div>
  <style>svg[hidden] { display: none; } dialog[open] { position: static; margin: 0; }</style>
  <script>
    const get = id => document.getElementById(id);
    const spinner = document.querySelector('svg#save-spinner');
    const files = new DataTransfer();
    files.items.add(new File(['synthetic'], 'fixture-chosen-file.txt'));
    get('private-file').files = files.files;
    get('custom-invalid').setCustomValidity('fixture-native-custom-validity');
    get('private-password').setCustomValidity('fixture-password-validation');
    window.passwordEvents = [];
    for (const type of ['input', 'change']) get('private-password').addEventListener(type, event => passwordEvents.push(event.type));
    get('some').indeterminate = true;
    get('notify').onclick = event => event.currentTarget.setAttribute('aria-checked', 'true');
    get('study-code').oninput = event => {
      event.currentTarget.removeAttribute('aria-invalid');
      get('code-error').hidden = true;
    };
    get('save').onclick = () => {
      get('save').disabled = true;
      spinner.removeAttribute('hidden');
      get('notice').hidden = false;
    };
    window.completeSave = () => {
      spinner.setAttribute('hidden', '');
      get('save').disabled = false;
      get('review').disabled = false;
    };
  </script>`;

async function checkBrowserForms({ origin, tool, evaluateGuest, stopSharing, waitForShare }) {
  const good = async (args, whileRunning) => {
    const result = await tool(args, whileRunning);
    assert.equal(result.isError, false, JSON.stringify(result.content));
    return result.content[0].text;
  };
  const bad = async (args, message, whileRunning) => {
    const result = await tool(args, whileRunning);
    assert.equal(result.isError, true, JSON.stringify(result.content));
    assert.match(result.content[0].text, message);
  };
  const snapshot = async (scope) => JSON.parse(await good({ action: 'snapshot', scope }));
  const formScope = { type: 'form', name: 'Study details' };
  const waitArgs = (until, options = {}) => ({ action: 'wait', scope: formScope, until, timeoutMs: 4000, ...options });
  const wait = async (until, whileRunning) => assert.match(await good(waitArgs(until), whileRunning), /Browser wait matched/);
  const control = (page, label) => {
    const found = page.controls.find(node => node.label === label);
    assert.ok(found, `Missing control: ${label}`);
    return found;
  };
  await good({ action: 'open', url: `${origin}/form` });
  const page = await snapshot();
  assert.ok(page.text.includes('Outside-only fixture text'));
  assert.deepEqual(page.scopes.find(scope => scope.id === 'study-form'), { type: 'form', name: 'Study details', id: 'study-form' });
  assert.doesNotMatch(JSON.stringify(page), /fixture-(?:opacity-|transparent-label|hidden-(?:label|heading|error)|native-custom-validity|password-|chosen-file)/);
  assert.ok(page.scopes.some(scope => scope.type === 'dialog' && scope.id === 'help-dialog'));
  assert.ok(!page.scopes.some(scope => ['closed-dialog', 'transparent-form'].includes(scope.id)));
  await bad({ action: 'snapshot', scope: { type: 'form', id: 'transparent-form' } }, /No visible form or dialog/);
  const dialog = await snapshot({ type: 'dialog', id: 'help-dialog' });
  assert.match(dialog.text, /Only in the dialog/);
  assert.deepEqual(dialog.controls.map(node => node.label), ['Dismiss']);
  await bad({ action: 'snapshot', scope: { type: 'dialog', id: 'closed-dialog' } }, /No visible form or dialog/);
  await bad(waitArgs({ kind: 'control-ready', label: 'Save' }, { scope: undefined }), /label is ambiguous/);
  const limited = await snapshot({ type: 'form', id: 'validation-limits' });
  assert.equal(limited.controls.length, 32);
  assert.ok(limited.controls.every(node => node.ref && node.invalid === true));
  assert.equal(limited.controls.filter(node => node.validationMessage === 'Visible test error').length, 30);
  assert.equal(limited.validation.length, 30);
  await wait({ kind: 'control-ready', label: 'Local fallback' });
  await wait({ kind: 'control-ready', label: 'Real label' });
  await wait({ kind: 'control-ready', label: 'Review details' });
  await wait({ kind: 'text-absent', text: 'fixture-opacity-validation' });
  await bad(waitArgs({ kind: 'control-ready', label: 'fixture-external-label' }, { timeoutMs: 250 }), /timed out/);

  const editing = await snapshot(formScope);
  assert.doesNotMatch(editing.text, /Outside-only|Only in the dialog/);
  assert.ok(!editing.controls.some(node => /Secret/.test(node.label) || node.label === 'Review'));
  assert.deepEqual(editing.unavailableControls.find(node => node.label === 'Review'), { type: 'button', label: 'Review' });
  assert.doesNotMatch(JSON.stringify(editing), /fixture-(?:opacity-|external-|hidden-|transparent-label|native-custom-validity|password-|private-error|chosen-file)|Secret (?:file|hidden control)/);
  assert.equal(editing.controls.filter(node => node.label === 'Password').length, 1);
  const { ref: passwordRef, ...passwordControl } = control(editing, 'Password');
  assert.deepEqual(passwordControl, { type: 'input', label: 'Password', fillable: true });
  const passwordText = 'fixture-password-replacement';
  const passwordFill = { action: 'fill', ref: passwordRef, text: passwordText };
  for (const action of ['click', 'hover', 'press']) {
    await bad({ action, ref: passwordRef, ...(action === 'press' ? { key: 'Enter' } : {}) }, /stale or unavailable/);
  }
  await evaluateGuest("document.getElementById('private-password').readOnly = true; void 0");
  await bad(passwordFill, /^This control is stale or unavailable\. Take a fresh snapshot\.$/);
  await evaluateGuest(`(() => {
    const field = document.getElementById('private-password');
    const toggle = document.getElementById('password-toggle');
    field.readOnly = false;
    field.addEventListener('focus', () => toggle.setAttribute('aria-expanded', 'false'), { once: true });
  })()`);
  await bad(passwordFill, /^This field could not be focused\. Take a fresh snapshot\.$/);
  assert.equal(await evaluateGuest(`(() => {
    const field = document.getElementById('private-password');
    return document.getElementById('password-toggle').getAttribute('aria-expanded') === 'false'
      && document.activeElement === field && field.getClientRects().length > 0 && field.value === field.defaultValue;
  })()`), true, 'Closing a still-laid-out popup on focus must leave the password unchanged');
  assert.deepEqual(await evaluateGuest('window.passwordEvents'), []);
  await evaluateGuest("document.getElementById('password-toggle').setAttribute('aria-expanded', 'true')");
  assert.equal(await good(passwordFill), 'Filled the text field.');
  assert.equal(await evaluateGuest(`document.getElementById('private-password').value === ${JSON.stringify(passwordText)}`), true);
  assert.deepEqual(await evaluateGuest('window.passwordEvents'), ['input', 'change']);
  const afterPassword = await snapshot(formScope);
  assert.doesNotMatch(JSON.stringify(afterPassword), /fixture-password-/);
  const { ref: filledRef, ...filledPasswordControl } = control(afterPassword, 'Password');
  assert.notEqual(filledRef, passwordRef);
  assert.deepEqual(filledPasswordControl, passwordControl);
  await bad({ action: 'click', ref: control(dialog, 'Dismiss').ref }, /stale or unavailable/);
  assert.ok(control(editing, 'Local fallback').ref);
  assert.ok(control(editing, 'Local placeholder').ref);
  assert.ok(control(editing, 'Real label').ref);
  assert.ok(control(editing, 'Review details').ref);
  assert.ok(control(editing, 'Continue').ref);
  for (const [id, label] of [['save-draft', 'SAVE DRAFT'], ['export-report', 'export report'], ['draft-update', 'Draft Update']]) {
    assert.equal(await evaluateGuest(`document.getElementById(${JSON.stringify(id)}).innerText`), label);
    assert.ok(control(editing, label).ref);
  }
  assert.ok(!editing.controls.some(node => node.label === 'fallback'));
  assert.equal(editing.controls.filter(node => node.label === 'Save').length, 1);
  assert.equal(control(editing, 'Archive').checked, false);
  assert.equal(control(editing, 'Some studies').checked, 'mixed');
  assert.equal(control(editing, 'Some columns').checked, 'mixed');
  assert.equal(control(editing, 'Notify').checked, false);
  assert.equal(control(editing, 'Study name').invalid, true);
  assert.equal(control(editing, 'Study name').validationMessage, undefined, 'Native validity is reported without its native message');
  for (const label of ['Unlinked error', 'Custom invalid']) {
    assert.equal(control(editing, label).invalid, true);
    assert.equal(control(editing, label).validationMessage, undefined);
  }
  assert.equal(control(editing, 'Study code').invalid, true);
  assert.equal(control(editing, 'Study code').validationMessage, 'Use a three-letter code');
  await good({ action: 'fill', ref: control(afterPassword, 'Study name').ref, text: 'Fixture study' });
  await good({ action: 'fill', ref: control(afterPassword, 'Study code').ref, text: 'ABC' });
  await good({ action: 'click', ref: control(afterPassword, 'Archive').ref });
  await good({ action: 'click', ref: control(afterPassword, 'Notify').ref });
  await good({ action: 'click', ref: control(afterPassword, 'Save').ref });
  await wait({ kind: 'control-ready', label: editing.unavailableControls.find(node => node.label === 'Review').label }, async () => {
    assert.equal(await evaluateGuest("document.getElementById('review').disabled"), true);
    await evaluateGuest("document.getElementById('review').disabled = false");
  });
  await wait({ kind: 'element-gone', id: 'save-spinner' }, () => evaluateGuest('window.completeSave()'));
  await bad(waitArgs({ kind: 'element-gone', id: 'save-spinner' }, { scope: undefined, timeoutMs: 250 }), /timed out/);
  await wait({ kind: 'text-present', text: 'CHANGES   SAVED' }, async () => {
    const rendered = await evaluateGuest(`(() => {
      const banner = document.querySelector('output');
      banner.textContent = 'changes saved';
      return banner.innerText;
    })()`);
    assert.equal(rendered, 'CHANGES SAVED');
  });
  await wait({ kind: 'text-absent', text: 'changes saved' });
  await wait({ kind: 'text-absent', text: 'Saving draft' }, () => evaluateGuest("document.getElementById('notice').remove()"));
  const saved = await snapshot(formScope);
  assert.match(saved.text, /CHANGES SAVED/);
  assert.equal(control(saved, 'Archive').checked, true);
  assert.equal(control(saved, 'Notify').checked, true);
  assert.equal(control(saved, 'Study name').invalid, undefined);
  assert.equal(control(saved, 'Study code').invalid, undefined);
  assert.ok(control(saved, 'Review').ref, 'A fresh snapshot returns a ref once the control is ready');
  await bad(waitArgs({ kind: 'text-present', text: 'Never changes' }), /cancel|abort/i, cancel => cancel());
  const afterCancel = await snapshot(formScope);
  assert.equal(afterCancel.url, saved.url);
  assert.equal(afterCancel.text, saved.text);
  assert.equal(control(afterCancel, 'Archive').checked, true);
  assert.equal(control(afterCancel, 'Notify').checked, true);
  assert.ok(control(afterCancel, 'Review').ref, 'Pi can still use the same shared page after cancellation');
  await bad(waitArgs({ kind: 'text-present', text: 'Outside-only fixture text' }, { timeoutMs: 250 }), /timed out after 250 ms \(text-present\)/);
  await bad(waitArgs({ kind: 'text-absent', text: 'Only in the dialog' }, { scope: { type: 'dialog', id: 'help-dialog' } }),
    /No visible form or dialog/, () => evaluateGuest("document.getElementById('help-dialog').close()"));
  assert.match(await good(waitArgs({ kind: 'element-gone', id: 'help-dialog' }, { scope: undefined })), /Browser wait matched/);
  await bad(waitArgs({ kind: 'text-present', text: 'Never changes' }), /shared page navigated/,
    () => evaluateGuest("history.pushState(null, '', '#updated')"));
  await bad(waitArgs({ kind: 'text-present', text: 'Never changes' }), /shared page navigated/,
    () => evaluateGuest("setTimeout(() => location.reload(), 0); void 0"));
  await waitForShare();
  await bad(waitArgs({ kind: 'text-present', text: 'Never changes' }), /no longer has browser access/, stopSharing);
  await bad({ action: 'snapshot' }, /Share a Browser/);
}

module.exports = { formPage, checkBrowserForms };
