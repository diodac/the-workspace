import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { dirname, join, posix } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from '@babel/parser';

const src = fileURLToPath(new URL('../', import.meta.url));
const inDirectory = (path: string, directory: string) => path.startsWith(`${directory}/`);

async function* modules(directory = ''): AsyncGenerator<string> {
  for (const entry of await readdir(join(src, directory), { withFileTypes: true })) {
    const path = posix.join(directory, entry.name);
    if (entry.isDirectory()) yield* modules(path);
    else if (/\.(?:mts|tsx?)$/.test(path) && !/\.test\.(?:mts|tsx?)$/.test(path)) yield path;
  }
}

function visitModule(source: string, file: string, inspect: (node: Record<string, unknown>) => void) {
  const ast = parse(source, { sourceType: 'module', plugins: ['typescript', ...(file.endsWith('.tsx') ? ['jsx' as const] : [])], createImportExpressions: true });
  function visit(value: unknown) {
    if (Array.isArray(value)) { value.forEach(visit); return; }
    if (!value || typeof value !== 'object') return;
    const node = value as Record<string, unknown>;
    inspect(node);
    for (const [key, child] of Object.entries(node)) if (key !== 'loc') visit(child);
  }
  visit(ast.program);
}

function imports(source: string, file: string): string[] {
  const result: string[] = [];
  visitModule(source, file, (node) => {
    if (node.type === 'ImportDeclaration' || node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration' || node.type === 'ImportExpression') {
      const specifier = node.source as { type?: string; value?: string } | undefined;
      if (specifier?.type === 'StringLiteral' && specifier.value) result.push(specifier.value);
    }
  });
  return result;
}

const hostExceptions = new Set([
  'electron/main.ts -> backend/server',
  'electron/app-restart.ts -> backend/terminal/pi-app-restart', // Protocol shared with the installed Pi extension.
  'electron/pi-extensions.ts -> backend/terminal/pi-launch', // Protocol shared with installed Pi extensions.
  'electron/pi-extensions.ts -> backend/terminal/agent-delegation-presets.ts?asset', // Settings reader shipped with the Pi delegation extension.
  ...['pi-question-status', 'pi-app-restart', 'pi-response-preview', 'pi-draft-files', 'pi-delegation', 'pi-browser', 'pi-notify', 'pi-launch', 'pi-inbox-state', 'pi-host-request', 'pi-canvas-tool'].map((file) => `electron/pi-extensions.ts -> backend/terminal/${file}.ts?asset`),
]);

function problem(file: string, specifier: string): string | undefined {
  const target = specifier.startsWith('.') ? posix.normalize(posix.join(dirname(file), specifier)) : specifier;
  const [layer] = file.split('/');
  const nodeOrElectron = specifier === 'electron' || isBuiltin(specifier);
  if (layer === 'client' && (nodeOrElectron || inDirectory(target, 'backend') || inDirectory(target, 'electron'))) return 'renderer crosses the desktop bridge';
  if (layer === 'backend' && (specifier === 'electron' || inDirectory(target, 'electron') || inDirectory(target, 'client'))) return 'backend depends on host or renderer';
  if (layer === 'shared' && (nodeOrElectron || /^(backend|client|electron)\//.test(target))) return 'shared contract depends on a runtime layer';
  if (/^client\/(layout|ui)\//.test(file) && /^client\/(workspace|vendor)\//.test(target)) return 'generic renderer module depends on a feature or vendor';
  if (layer === 'electron' && inDirectory(target, 'backend') && !hostExceptions.has(`${file} -> ${target}`)) return 'host bypasses the backend facade';
  if (file === 'backend/terminal/sessions.ts' && /^backend\/terminal\/(herdr(?:-provider)?|stream|activity)(?:\.ts)?$/.test(target)) return 'session coordination depends on the Herdr implementation';
}

test('production modules keep the desktop, renderer, layout and session import boundaries', async () => {
  const failures: string[] = [];
  for await (const file of modules()) {
    for (const specifier of imports(await readFile(join(src, file), 'utf8'), file)) {
      const issue = problem(file, specifier);
      if (issue) failures.push(`${file} -> ${specifier}: ${issue}`);
    }
  }
  assert.deepEqual(failures, []);
});

const localeDateMethods = new Set(['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString', 'toDateString', 'toTimeString']);

function dateFormatViolations(source: string, file: string): string[] {
  const failures: string[] = [];
  visitModule(source, file, (node) => {
    if (node.type !== 'MemberExpression' && node.type !== 'OptionalMemberExpression') return;
    const property = node.property as { type: string; name?: string; value?: string };
    const object = node.object as { type: string; name?: string };
    const name = node.computed ? property.value : property.name;
    if (name && (localeDateMethods.has(name) || (name === 'DateTimeFormat' && object.name === 'Intl'))) {
      const { start } = node.loc as { start: { line: number } };
      failures.push(`${file}:${start.line}: ${name} bypasses formatLocalDateTime for UI timestamps`);
    }
  });
  return failures;
}

test('first-party UI uses the shared timestamp format instead of locale date formatting', async () => {
  const failures: string[] = [];
  for await (const file of modules()) {
    if (!/^(client|electron)\//.test(file) || inDirectory(file, 'client/vendor')) continue;
    failures.push(...dateFormatViolations(await readFile(join(src, file), 'utf8'), file));
  }
  assert.deepEqual(failures, []);
  assert.equal(dateFormatViolations(`date.toLocaleString(); date?.['toLocaleDateString'](); new Intl.DateTimeFormat();`, 'fixture.ts').length, 3);
});
