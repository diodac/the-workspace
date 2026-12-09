import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import CssWorker from 'monaco-editor/language/css/css.worker?worker';
import HtmlWorker from 'monaco-editor/language/html/html.worker?worker';
import JsonWorker from 'monaco-editor/language/json/json.worker?worker';
import TypeScriptWorker from 'monaco-editor/language/typescript/ts.worker?worker';

(globalThis as typeof globalThis & { MonacoEnvironment: { getWorker(moduleId: string, label: string): Worker } }).MonacoEnvironment = {
  getWorker: (_moduleId, label) => {
    switch (label) {
      case 'css': case 'scss': case 'less': return new CssWorker();
      case 'html': case 'handlebars': case 'razor': return new HtmlWorker();
      case 'json': return new JsonWorker();
      case 'typescript': case 'javascript': return new TypeScriptWorker();
      default: return new EditorWorker();
    }
  },
};

export { monaco };

export function watchMonacoTheme() {
  const scheme = matchMedia('(prefers-color-scheme: dark)');
  const update = () => {
    const choice = document.documentElement.dataset.theme;
    monaco.editor.setTheme(choice === 'dark' || (choice !== 'light' && scheme.matches) ? 'vs-dark' : 'vs');
  };
  update();
  const observer = new MutationObserver(update);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  scheme.addEventListener('change', update);
  return () => { observer.disconnect(); scheme.removeEventListener('change', update); };
}
