import { useEffect, useRef } from 'react';
import * as monaco from 'monaco-editor/editor/editor.api';
import 'monaco-editor/basic-languages/monaco.contribution';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import type { TextFile } from '../../shared/desktop-api';

(globalThis as typeof globalThis & { MonacoEnvironment: { getWorker(): Worker } }).MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
};

export default function CodePreview({ path, text }: TextFile) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const extension = /\.[^.\/]+$/.exec(path.toLowerCase())?.[0];
    const name = path.split('/').at(-1);
    const language = monaco.languages.getLanguages().find((entry) =>
      (extension && entry.extensions?.includes(extension)) || (name && entry.filenames?.includes(name)))?.id;
    const model = monaco.editor.createModel(text, language ?? 'plaintext');
    const scheme = matchMedia('(prefers-color-scheme: dark)');
    const theme = () => {
      const choice = document.documentElement.dataset.theme;
      return choice === 'dark' || (choice !== 'light' && scheme.matches) ? 'vs-dark' : 'vs';
    };
    const editor = monaco.editor.create(host.current!, {
      model, theme: theme(), readOnly: true, domReadOnly: true, automaticLayout: true, ariaLabel: 'Code preview',
      minimap: { enabled: false }, links: false, contextmenu: false, scrollBeyondLastLine: false,
      fontSize: 13, editContext: false,
    });
    const update = () => monaco.editor.setTheme(theme());
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    scheme.addEventListener('change', update);
    return () => { observer.disconnect(); scheme.removeEventListener('change', update); editor.dispose(); model.dispose(); };
  }, [path, text]);
  return <div className="min-h-0 min-w-0 flex-1" ref={host} />;
}
