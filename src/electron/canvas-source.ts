import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, readFile, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { parseCanvasLink } from '../shared/canvas-preview';

const sourceLimit = 1024 * 1024;
const cursorRuntime = '/Applications/Cursor.app/Contents/Resources/app/extensions/cursor-agent-exec/dist/canvas-runtime';
// Use the runtime from the local Cursor installation, not a bundled copy or a
// server under the agent's control. Revalidate these adapters after an upgrade.
const kits = {
  'cursor/canvas': ['canvas-runtime.esm.js', '33203118ad4b97829cdef1fe91b0fea708fc7708702ee0c4092894918488d492'],
  'cursor/pages': ['canvas-runtime-cursor-pages.esm.js', 'b1770ad8f33f4a874455359183826a797f0dd992893a4f662421ab54bc0cdbcd'],
} as const;
type Kit = keyof typeof kits;

export async function readCanvasSource(home: string, href: unknown): Promise<string> {
  const link = parseCanvasLink(href);
  if (!link || link.path !== join(home, '.cursor', 'projects', link.project, 'canvases', link.name)) throw new Error('Canvas link is outside the local Cursor canvases directory.');
  try {
    const path = join(await realpath(home), '.cursor', 'projects', link.project, 'canvases', link.name);
    if (await realpath(link.path) !== path) throw new Error();
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      const current = await stat(path);
      if (!info.isFile() || info.nlink !== 1 || info.size > sourceLimit || info.dev !== current.dev || info.ino !== current.ino || await realpath(path) !== path) throw new Error();
      const buffer = Buffer.alloc(sourceLimit + 1);
      const { bytesRead } = await file.read({ buffer, length: buffer.length, position: 0 });
      if (bytesRead > sourceLimit) throw new Error();
      return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead));
    } finally { await file.close(); }
  } catch { throw new Error('Could not read the local Canvas. It must be a regular, non-linked TSX file of at most 1 MiB.'); }
}

export async function compileCanvas(source: string): Promise<{ module: string; kit: Kit }> {
  try {
    // Transform text only. Never bundle/resolve imports, load config or run plugins from an artifact.
    const { default: ts } = await import('canvas-typescript');
    const { outputText, diagnostics } = ts.transpileModule(source, {
      fileName: 'canvas.tsx', reportDiagnostics: true, compilerOptions: {
        jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, verbatimModuleSyntax: true,
      },
    });
    if (diagnostics?.some(({ category }) => category === ts.DiagnosticCategory.Error)) throw new Error();
    const emitted = ts.createSourceFile('canvas.js', outputText, ts.ScriptTarget.ES2022);
    let kit: Kit | undefined;
    const edits = [];
    for (const statement of emitted.statements) {
      if (ts.isExportDeclaration(statement) && statement.moduleSpecifier) throw new Error();
      if (!ts.isImportDeclaration(statement)) continue;
      const { importClause, moduleSpecifier } = statement;
      const specifier = ts.isStringLiteral(moduleSpecifier) ? moduleSpecifier.text : '';
      if (!Object.hasOwn(kits, specifier) || (kit && kit !== specifier)) throw new Error();
      kit = specifier as Kit;
      // Cursor's mountCanvas installs the SDK and its React on globalThis
      // before importing the compiled module. Preserve aliases and use that React.
      if (!importClause?.namedBindings || importClause.name || !ts.isNamedImports(importClause.namedBindings)) throw new Error();
      const bindings = importClause.namedBindings.elements.map(({ propertyName, name }) =>
        `const ${name.text} = globalThis[${JSON.stringify(propertyName?.text ?? name.text)}];`);
      edits.push({ start: statement.getStart(emitted), end: statement.end, code: bindings.join('\n') });
    }
    let module = outputText;
    for (const edit of edits.reverse()) module = module.slice(0, edit.start) + edit.code + module.slice(edit.end);
    return { module, kit: kit ?? 'cursor/canvas' };
  } catch { throw new Error('Could not compile Canvas. Use a single TSX module with a default component and named imports from one Cursor Canvas kit.'); }
}

export async function loadCanvasRuntime(kit: Kit): Promise<string> {
  const [file, hash] = kits[kit];
  try {
    const path = join(cursorRuntime, file);
    if ((await stat(path)).size > 1024 * 1024) throw new Error();
    const bytes = await readFile(path);
    if (createHash('sha256').update(bytes).digest('hex') === hash) return bytes.toString('utf8');
  } catch { /* Missing or modified runtimes fail closed. */ }
  throw new Error('Canvas preview needs a supported Cursor runtime from Cursor 3.32.10 in /Applications/Cursor.app.');
}
