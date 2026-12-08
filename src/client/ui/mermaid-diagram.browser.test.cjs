const assert = require('node:assert/strict');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { chromium } = require('playwright');

const source = `flowchart LR
  A[(System A)] -->|3 zlecenie| B[(System B)]
  B -->|8 status i link do obrazów| A
  B -->|12 opis po podpisie| A`;

test('Mermaid flowchart edge labels have opaque backgrounds in the rendered SVG image', { timeout: 45_000 }, async (t) => {
  const { createServer } = await import('vite');
  const cacheDir = await mkdtemp(path.join(tmpdir(), 'mermaid-vite-'));
  const server = await createServer({
    root: path.resolve(__dirname, '../..'), cacheDir, configFile: false, appType: 'custom',
    esbuild: { jsx: 'automatic' }, server: { host: '127.0.0.1', port: 0, hmr: false },
    optimizeDeps: { noDiscovery: true, include: ['react', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'react-dom/client', 'mermaid'] },
    plugins: [{ name: 'mermaid-test-page', configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (req.url !== '/') return next();
        res.setHeader('content-type', 'text/html; charset=utf-8');
        res.end(await server.transformIndexHtml('/', `<!doctype html><link rel="icon" href="data:,"><div id="root"></div>
          <script type="module">
            import { createElement } from 'react';
            import { createRoot } from 'react-dom/client';
            import { MermaidDiagram } from '/client/ui/mermaid-diagram.tsx';
            createRoot(document.querySelector('#root')).render(createElement(MermaidDiagram, { source: ${JSON.stringify(source)} }));
          </script>`));
      });
    } }],
  });
  t.after(async () => { await server.close(); await rm(cacheDir, { recursive: true, force: true }); });
  await server.listen();
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(10_000);
  page.on('pageerror', error => t.diagnostic(error.stack));
  page.on('console', message => { if (message.type() === 'error') t.diagnostic(message.text()); });
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`);
  const image = page.getByRole('img', { name: 'Mermaid diagram' });
  await image.evaluate(async (image) => {
    await image.decode();
    // Inspect the SVG's own CSS in an isolated document, not the surrounding page.
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-same-origin');
    frame.src = image.src;
    document.body.append(frame);
  });
  const backgrounds = page.frameLocator('iframe').locator('.edgeLabel rect.background');
  await backgrounds.first().waitFor({ state: 'attached' });
  const styles = await backgrounds.evaluateAll(rects => rects.map(rect => {
    const { opacity, fillOpacity } = getComputedStyle(rect);
    return [rect.closest('.edgeLabel').textContent.trim(), opacity, fillOpacity];
  }));
  assert.deepEqual(styles.sort(), [
    ['12 opis po podpisie', '1', '1'], ['3 zlecenie', '1', '1'], ['8 status i link do obrazów', '1', '1'],
  ]);
});
