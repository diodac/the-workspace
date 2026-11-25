import { useEffect, useRef, useState } from 'react';
import type { ChangedRepo, GitDiffLayout, PatchRequest } from '../../shared/git-changes';

import type { OnReviewSurfaceTarget } from '../ui/review';
import { patchReview } from '../../shared/git-review';

const origin = 'workspace-git://viewer';
export function GitReviewFrame({ repo, root, task, onTarget, layout }: { layout: GitDiffLayout; repo: ChangedRepo; root: string; task: string; onTarget?: OnReviewSurfaceTarget }) {
  const channel = useRef<MessagePort | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!loaded || !frame.current?.contentWindow) return;
    const requests = new Map<string, PatchRequest>();
    for (const file of repo.files) for (const side of ['working', 'index'] as const) {
      if (file[side] === ' ' || (side === 'index' && file.index === '?')) continue;
      const category = side === 'index' ? 'Staged' : file.working === '?' ? 'Untracked' : 'Unstaged';
      requests.set(`${category}/${file.path}`, { repo: repo.id, path: file.path, side });
    }
    const { port1, port2 } = new MessageChannel();
    channel.current = port1;
    let generation = 0;
    let current: { request: PatchRequest; patch: string } | undefined;
    port1.onmessage = async ({ data }) => {
      if (typeof data !== 'string') {
        if (data?.clear) { onTarget?.(undefined); return; }
        if (!current || !onTarget || data?.version !== generation || ![data.left, data.top, data.bottom].every(Number.isFinite)) return;
        const review = patchReview(current.request, current.patch, data.start, data.end, data.rendered === true, data.side === 'before' || data.side === 'after' ? data.side : undefined);
        if (!review) return;
        const el = frame.current;
        if (!el || data.left < 0 || data.left > el.clientWidth || data.bottom < 0 || data.top > el.clientHeight || data.top > data.bottom) return;
        onTarget(review.target, () => { const box = el.getBoundingClientRect(); return { left: box.left + data.left, top: box.top + Math.max(0, data.top), bottom: box.top + Math.min(box.height, data.bottom) }; }, review.source);
        return;
      }
      const request = requests.get(data);
      if (!request) return;
      const version = ++generation;
      current = undefined; onTarget?.(undefined);
      port1.postMessage({ version, patch: 'Loading patch…' });
      try {
        const patch = await window.workspace.gitPatch(root, task, request);
        if (version !== generation) return;
        current = { request, patch };
        port1.postMessage({ version, patch: patch || 'No text changes.' });
      } catch (e) { if (version === generation) port1.postMessage({ version, patch: String(e) }); }
    };
    frame.current.contentWindow.postMessage([...requests.keys()], origin, [port2]);
    return () => { ++generation; channel.current = null; port1.close(); };
  }, [repo, root, task, loaded, onTarget]);
  useEffect(() => { channel.current?.postMessage({ layout }); }, [layout, loaded, repo, root, task, onTarget]);
  return <iframe ref={frame} title="Isolated Git review" sandbox="allow-scripts allow-same-origin" referrerPolicy="no-referrer" className="min-h-0 w-full flex-1 border-0" src={`${origin}/index.html`} onLoad={() => setLoaded(true)} />;
}
