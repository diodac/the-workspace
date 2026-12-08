import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { parseExpression } from '@babel/parser';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

const resolve = (file: string) => fileURLToPath(new URL(file, import.meta.url));

// Use only Playwright's browser-side engines. Do not ship or start its CDP server.
function browserPlaywright() {
  const require = createRequire(import.meta.url);
  return {
    name: 'workspace-browser-playwright',
    buildStart(this: { emitFile(file: { type: 'asset'; fileName: string; source: string }): void }) {
      const bundle = readFileSync(require.resolve('playwright-core/lib/coreBundle'), 'utf8');
      const literal = bundle.match(/\/\/ packages\/playwright-core\/src\/generated\/injectedScriptSource\.ts\n[^]*?\n    source\d* = (.+);\n/)?.[1];
      const source = literal && parseExpression(literal);
      if (!source || source.type !== 'StringLiteral') throw new Error('Review the pinned Playwright injected bundle before upgrading Playwright.');
      const ariaNode = 'function toAriaNode(element, options, nameSourceElements) {';
      const accessibleName = 'function getTextAlternativeInternal(element, options) {';
      if ([ariaNode, accessibleName].some(anchor => source.value.split(anchor).length !== 2)) throw new Error('Review password handling in the Playwright aria snapshot engine.');
      const protectedInput = "element instanceof HTMLInputElement && ['password', 'file', 'hidden'].includes(element.type)";
      const redacted = source.value.replace(ariaNode, `${ariaNode}\n  if (${protectedInput}) return null;`)
        .replace(accessibleName, `${accessibleName}\n  if (${protectedInput}) return emptyCompositeString();`);
      this.emitFile({ type: 'asset', fileName: 'playwright-injected.txt',
        source: `// Playwright (Apache-2.0), modified by The Workspace to exclude protected fields from accessibility output.\n${redacted}` });
      const core = join(require.resolve('playwright-core/package.json'), '..');
      for (const file of ['LICENSE', 'NOTICE', 'ThirdPartyNotices.txt']) {
        this.emitFile({ type: 'asset', fileName: `licenses/playwright/${file}`, source: readFileSync(join(core, file), 'utf8') });
      }
    },
  };
}

export default defineConfig({
  main: { plugins: [browserPlaywright()], build: { rollupOptions: { input: { index: resolve('./src/electron/main.ts') } } } },
  preload: { build: { rollupOptions: { input: { index: resolve('./src/electron/preload.ts') } } } },
  renderer: {
    root: resolve('./src/client'),
    resolve: { alias: { '@': resolve('./src/client') } },
    plugins: [react(), tailwindcss()],
    build: { rollupOptions: { input: resolve('./src/client/index.html') } },
  },
});
