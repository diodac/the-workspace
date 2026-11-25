import React, { Component, useEffect, useState } from 'react';
import { patchDomSelection } from '../shared/patch-dom-selection';
import { FileSidebar } from './file-sidebar';
import { createRoot } from 'react-dom/client';
import { FileTree, useFileTree } from '@pierre/trees/react';
import { PatchDiff } from '@pierre/diffs/react';

import type { GitDiffLayout } from '../shared/git-changes';

class PatchBoundary extends Component<{ patch: string; layout: GitDiffLayout }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    const { patch } = this.props;
    const lines = patch.split('\n');
    if (this.state.failed || !patch.startsWith('diff --git ') || !patch.includes('\n@@ ') || patch.includes('\ndiff --git ') || patch.length > 200_000 || lines.length > 4000 || lines.some(line => line.length > 4000)) return <pre>{patch}</pre>;
    return <PatchDiff patch={patch} disableWorkerPool edit={false} options={{ preferredHighlighter: 'shiki-js', lineDiffType: 'none', diffStyle: this.props.layout }} />;
  }
}
function View({ paths, port }: { paths: string[]; port: MessagePort }) {
  const [layout, setLayout] = useState<GitDiffLayout>('unified');
  const [{ patch, version }, setPatch] = useState({ patch: 'Select a changed file.', version: 0 });
  function selection(host: HTMLElement) {
    const selected = patchDomSelection(host, patch);
    if (!selected) { port.postMessage({ clear: true }); return; }
    const { start, end, rect: { left, top, bottom } } = selected;
    port.postMessage({ version, start, end, left, top, bottom, side: selected.side, rendered: !!host.querySelector('diffs-container') });
  }
  const { model } = useFileTree({ paths, initialExpansion: 'open', dragAndDrop: false, renaming: false, search: false,
    onSelectionChange: selected => { if (selected.length === 1 && paths.includes(selected[0])) port.postMessage(selected[0]); } });
  useEffect(() => { port.onmessage = e => { if (e.data?.layout === 'split' || e.data?.layout === 'unified') setLayout(e.data.layout);
    else if (typeof e.data?.patch === 'string') setPatch(e.data); }; return () => port.close(); }, [port]);
  return <main onPointerDown={() => port.postMessage({ clear: true })} onScrollCapture={() => port.postMessage({ clear: true })}><FileSidebar><FileTree model={model} style={{ height: '100%' }} /></FileSidebar><article onPointerUp={e => selection(e.currentTarget)} onKeyUp={e => selection(e.currentTarget)}><PatchBoundary key={patch} patch={patch} layout={layout} /></article></main>;
}
const root = createRoot(document.getElementById('root')!);
let generation = 0;
window.addEventListener('message', e => {
  if (e.source !== parent || !Array.isArray(e.data) || !e.ports[0]) return;
  root.render(<View key={++generation} paths={e.data} port={e.ports[0]} />);
});
