import { useEffect, useLayoutEffect, useRef } from 'react';
import * as monaco from 'monaco-editor/editor/editor.api';
import 'monaco-editor/basic-languages/monaco.contribution';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import type { TextFile } from '../../shared/desktop-api';
import type { OnReviewTarget, ReviewTarget } from '../ui/review';
import { fileFindLimit, type FileFindRequest } from './file-find';

(globalThis as typeof globalThis & { MonacoEnvironment: { getWorker(): Worker } }).MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
};

export default function CodePreview({ path, text, onReviewTarget, markedTargets, find }: TextFile & {
  onReviewTarget?: OnReviewTarget; markedTargets?: readonly ReviewTarget[]; find?: FileFindRequest;
}) {
  const host = useRef<HTMLDivElement>(null);
  const mounted = useRef<{ model: monaco.editor.ITextModel; editor: monaco.editor.IStandaloneCodeEditor; marks: monaco.editor.IEditorDecorationsCollection }>(null);
  useLayoutEffect(() => {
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
    mounted.current = { model, editor, marks: editor.createDecorationsCollection() };
    const selection = onReviewTarget && editor.onDidChangeCursorSelection(({ selection }) => {
      const start = selection.getStartPosition();
      const quote = model.getValueInRange(selection);
      if (!quote.trim()) { onReviewTarget(undefined); return; }
      onReviewTarget({ start: model.getOffsetAt(start), end: model.getOffsetAt(selection.getEndPosition()), quote }, () => {
        const position = editor.getScrolledVisiblePosition(start);
        const rect = editor.getDomNode()?.getBoundingClientRect();
        if (!position || !rect || position.top < 0 || position.top >= rect.height) return;
        const top = rect.top + position.top;
        return { left: rect.left + position.left, top, bottom: top + position.height };
      });
    });
    const update = () => monaco.editor.setTheme(theme());
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    scheme.addEventListener('change', update);
    return () => {
      mounted.current = null;
      selection?.dispose(); observer.disconnect(); scheme.removeEventListener('change', update); editor.dispose(); model.dispose();
    };
  }, [path, text, onReviewTarget]);
  useEffect(() => {
    const current = mounted.current;
    if (!current) return;
    const { model, marks } = current;
    marks.set((markedTargets ?? []).map(({ start, end }) => ({
      range: monaco.Range.fromPositions(model.getPositionAt(start), model.getPositionAt(end)),
      options: { className: 'review-mark' },
    })));
  }, [markedTargets, path, text, onReviewTarget]);
  const { query, report } = find ?? {};
  useLayoutEffect(() => {
    const current = mounted.current;
    if (!current || !query || !report) return;
    const { editor, model } = current;
    const matches = model.findMatches(query, false, false, false, null, false, fileFindLimit + 1);
    const highlights = editor.createDecorationsCollection(matches.slice(0, fileFindLimit).map(({ range }) => ({
      range, options: { className: 'file-find-match', zIndex: 1 },
    })));
    const active = editor.createDecorationsCollection();
    let live = true;
    report({ total: matches.length, select(index) {
      const range = matches[index]?.range;
      if (!live || !range || model.isDisposed()) return;
      active.set([{ range, options: { className: 'file-find-active', zIndex: 2 } }]);
      editor.revealRangeInCenterIfOutsideViewport(range);
    } });
    return () => {
      live = false;
      if (!model.isDisposed()) { active.clear(); highlights.clear(); }
      report(undefined);
    };
  }, [path, text, onReviewTarget, query, report]);
  return <div className="min-h-0 min-w-0 flex-1" ref={host} data-file-code />;
}
