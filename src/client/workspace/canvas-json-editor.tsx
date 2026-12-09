import { useEffectEvent, useLayoutEffect, useRef } from 'react';
import { Button } from '../ui/shadcn/button';
import { monaco, watchMonacoTheme } from './monaco-runtime';

export default function CanvasJsonEditor({ initial, disabled, onChange }: {
  initial: string; disabled: boolean; onChange(value: string): void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const mounted = useRef<monaco.editor.IStandaloneCodeEditor>(null);
  const initialValue = useRef(initial);
  const emitChange = useEffectEvent(onChange);
  useLayoutEffect(() => {
    const model = monaco.editor.createModel(initialValue.current, 'json');
    model.updateOptions({ tabSize: 2, insertSpaces: true });
    const stopWatchingTheme = watchMonacoTheme();
    const editor = monaco.editor.create(host.current!, {
      model, ariaLabel: 'Additional properties (JSON)', automaticLayout: true, editContext: false, tabFocusMode: true,
      fontSize: 13, lineHeight: 20, lineNumbersMinChars: 2, padding: { top: 6, bottom: 6 },
      minimap: { enabled: false }, links: false, contextmenu: false, stickyScroll: { enabled: false },
      scrollBeyondLastLine: false, scrollbar: { alwaysConsumeMouseWheel: false }, wordWrap: 'on',
    });
    mounted.current = editor;
    const change = model.onDidChangeContent(() => emitChange(model.getValue()));
    return () => {
      mounted.current = null;
      change.dispose(); stopWatchingTheme(); editor.dispose(); model.dispose();
    };
  }, []);
  useLayoutEffect(() => { mounted.current?.updateOptions({ readOnly: disabled }); }, [disabled]);

  return <>
    <div ref={host} className="h-36 min-w-0 overflow-hidden rounded-lg border border-input focus-within:border-ring" />
    <Button size="xs" type="button" variant="compact-outline" className="justify-self-end" disabled={disabled}
      onClick={() => void mounted.current?.getAction('editor.action.formatDocument')?.run()}>Format JSON</Button>
  </>;
}
