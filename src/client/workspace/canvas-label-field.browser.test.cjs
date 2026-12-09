const assert = require('node:assert/strict');
const { once } = require('node:events');
const { mkdtemp, rm } = require('node:fs/promises');
const { createServer: createHttpServer } = require('node:http');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { chromium } = require('playwright');

// Exercise the real renderer and modal focus handling in Chromium, without Electron or a live canvas.
test('canvas node editing keeps description, labels and validated JSON separate', async (t) => {
  const { createServer } = await import('vite');
  const { default: react } = await import('@vitejs/plugin-react');
  const { default: tailwindcss } = await import('@tailwindcss/vite');
  const root = path.resolve(__dirname, '../..');
  const cacheDir = await mkdtemp(path.join(tmpdir(), 'canvas-labels-vite-'));
  const server = await createServer({
    root, cacheDir, configFile: false, server: { middlewareMode: true, hmr: false },
    resolve: { alias: { '@': path.join(root, 'client') } },
    optimizeDeps: { noDiscovery: true, include: [
      'react', 'react/jsx-runtime', 'react-dom/client', '@base-ui/react/combobox', 'lucide-react', 'radix-ui', 'class-variance-authority', 'cn',
      'react-markdown', 'remark-gfm',
    ] },
    plugins: [react(), tailwindcss()],
  });
  t.after(async () => { await server.close(); await rm(cacheDir, { recursive: true, force: true }); });
  const http = createHttpServer(async (req, res) => {
    if (req.url === '/favicon.ico') { res.writeHead(204).end(); return; }
    if (req.url !== '/') return server.middlewares(req, res);
    res.setHeader('content-type', 'text/html');
    res.end(await server.transformIndexHtml('/', `<!doctype html><meta charset="utf-8"><div id="root"></div>
      <script type="module">
        import '/client/styles.css';
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { CanvasItemEditor } from '/client/workspace/canvas-item-editor.tsx';
        import { canvasNodeEdit } from '/shared/canvas.mts';
        const node = { id: 'api', labels: [' Legacy '], props: { name: 'API', description: 'Existing description', retries: 2 } };
        const target = { snapshot: { revision: 'r1', diagram: { version: 1, nodes: [node,
          { id: 'db', labels: ['Database', 'Service'], props: { name: 'DB' } },
          { id: 'mesh', labels: ['SERVICE', 'Service mesh'], props: { name: 'Mesh' } },
        ], edges: [], layout: {} } }, item: canvasNodeEdit(node) };
        function Fixture() {
          const [open, setOpen] = useState(true);
          const [saved, setSaved] = useState(null);
          return React.createElement(React.Fragment, null,
            React.createElement('button', { onClick: () => setOpen(true) }, 'Edit'),
            React.createElement('output', { 'data-testid': 'saved' }, JSON.stringify(saved)),
            open && React.createElement(CanvasItemEditor, { target, close: () => setOpen(false), apply: async item => setSaved(item) }));
        }
        createRoot(document.querySelector('#root')).render(React.createElement(Fixture));
      </script>`));
  }).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => http.close(resolve)));
  await once(http, 'listening');
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const pageErrors = [];
  page.on('pageerror', error => { pageErrors.push(error.message); t.diagnostic(error.stack || error.message); });
  page.on('console', message => { if (message.type() === 'error') t.diagnostic(message.text()); });
  await page.goto(`http://127.0.0.1:${http.address().port}/`);
  const dialog = page.getByRole('dialog');
  const name = dialog.getByRole('textbox', { name: 'Name', exact: true });
  const description = dialog.getByRole('textbox', { name: 'Description (optional)' });
  const write = dialog.getByRole('tab', { name: 'Write', exact: true });
  const markdown = '## Routing\n\nHandles **requests** for `api`.';
  const labels = dialog.getByRole('combobox', { name: 'Labels' });
  const json = dialog.getByRole('textbox', { name: 'Additional properties (JSON)' });
  const options = dialog.getByRole('option');
  const saved = page.getByTestId('saved');
  const isFocused = locator => locator.evaluate(el => el === document.activeElement);

  await name.waitFor();
  assert.equal(await isFocused(name), true);
  await name.press('Tab');
  assert.equal(await isFocused(write), true);
  await write.press('Tab');
  assert.equal(await isFocused(description), true);
  assert.equal(await description.inputValue(), 'Existing description');
  await description.fill(markdown);
  await dialog.getByRole('tab', { name: 'Preview', exact: true }).click();
  const preview = dialog.getByRole('tabpanel', { name: 'Preview' });
  await preview.getByRole('heading', { name: 'Routing', level: 2 }).waitFor();
  assert.equal(await preview.locator('strong').textContent(), 'requests');
  assert.equal(await preview.locator('code').textContent(), 'api');
  assert.equal(await saved.textContent(), 'null');
  await write.click();
  assert.equal(await description.inputValue(), markdown);
  await description.press('Tab');
  assert.equal(await isFocused(labels), true);
  await json.waitFor({ state: 'attached' });
  await labels.press('ArrowDown');
  await dialog.getByRole('option', { name: 'Database', exact: true }).waitFor();
  assert.deepEqual(await options.allTextContents(), ['Database', 'Service', 'Service mesh']);

  await labels.fill('  sErViCe  ');
  await dialog.getByRole('option', { name: 'Service', exact: true }).waitFor();
  assert.deepEqual(await options.allTextContents(), ['Service', 'Service mesh']);
  await labels.press('Enter');
  await dialog.getByRole('button', { name: 'Remove Service', exact: true }).waitFor();
  assert.equal(await saved.textContent(), 'null');

  await labels.fill(' SERVICE ');
  await dialog.getByText('Label already added.').waitFor();
  await labels.press('Enter');
  assert.equal(await dialog.getByRole('button', { name: 'Remove Service', exact: true }).count(), 1);
  assert.equal(await dialog.getByRole('button', { name: 'Remove Service mesh', exact: true }).count(), 0);
  assert.equal(await saved.textContent(), 'null');

  await labels.fill('  Queue Label  ');
  await dialog.getByRole('option', { name: 'Add “Queue Label”' }).waitFor();
  await labels.press('Enter');
  await dialog.getByRole('button', { name: 'Remove Queue Label' }).waitFor();
  await page.mouse.move(0, 0); // Keep pointer hover from competing with keyboard navigation.
  await labels.fill('mesh');
  const addMesh = dialog.getByRole('option', { name: 'Add “mesh”' });
  await addMesh.waitFor();
  // Rendering the list and auto-highlighting its first option are separate updates.
  const highlighted = id => page.waitForFunction(optionId => document.activeElement?.getAttribute('aria-activedescendant') === optionId, id);
  await highlighted(await dialog.getByRole('option', { name: 'Service mesh', exact: true }).getAttribute('id'));
  await labels.press('ArrowDown');
  await highlighted(await addMesh.getAttribute('id'));
  await labels.press('Enter');
  await dialog.getByRole('button', { name: 'Remove mesh', exact: true }).click();
  assert.equal(await isFocused(labels), true);
  assert.equal(await dialog.getByRole('button', { name: 'Remove mesh', exact: true }).count(), 0);
  await labels.press('ArrowLeft');
  await page.keyboard.press('Delete');
  assert.equal(await dialog.getByRole('button', { name: 'Remove Queue Label' }).count(), 0);

  await labels.fill('Dat');
  await dialog.getByRole('option', { name: 'Database', exact: true }).waitFor();
  await labels.press('Escape');
  await dialog.getByRole('listbox').waitFor({ state: 'hidden' });
  assert.equal(await isFocused(labels), true);
  assert.equal(await labels.inputValue(), '');
  await labels.press('ArrowDown');
  await dialog.getByRole('listbox').waitFor();
  await labels.press('Tab');
  await dialog.getByRole('listbox').waitFor({ state: 'hidden' });
  assert.equal(await isFocused(json), true);
  await json.press('Tab');
  const format = dialog.getByRole('button', { name: 'Format JSON' });
  assert.equal(await isFocused(format), true);
  await labels.fill('  Queue Label  ');
  await dialog.getByRole('option', { name: 'Add “Queue Label”' }).waitFor();
  await labels.press('Enter');
  const apply = dialog.getByRole('button', { name: 'Apply' });
  const replaceJson = async raw => {
    await json.focus();
    await json.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');
    await page.keyboard.insertText(raw);
  };
  await replaceJson('{"retries":');
  await dialog.locator('.squiggly-error').first().waitFor();
  await apply.click();
  await dialog.getByRole('alert').waitFor();
  assert.equal(await saved.textContent(), 'null');
  await replaceJson('{"description":"duplicate"}');
  await apply.click();
  assert.equal(await dialog.getByRole('alert').textContent(), 'Edit description in its separate field.');
  assert.equal(await saved.textContent(), 'null');
  await replaceJson('{"retries":4,"enabled":true}');
  await format.click();
  await dialog.locator('.view-line').filter({ hasText: '"enabled": true' }).waitFor();
  await apply.click();
  await dialog.waitFor({ state: 'hidden' });
  const item = JSON.parse(await saved.textContent());
  assert.deepEqual(item.labels, [' Legacy ', 'Service', 'Queue Label']);
  assert.equal(item.description, markdown);
  assert.deepEqual(JSON.parse(item.extraPropsJson), { retries: 4, enabled: true });

  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await dialog.getByRole('button', { name: 'Remove Legacy' }).click();
  await dialog.getByRole('button', { name: 'Apply' }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual(JSON.parse(await saved.textContent()).labels, []);
  assert.deepEqual(pageErrors, []);
});
