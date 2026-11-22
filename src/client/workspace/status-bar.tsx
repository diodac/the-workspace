import * as Popover from '@radix-ui/react-popover';
import { Activity, GitBranch, RefreshCw, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { PerformanceSample, RepositoryStatus } from '../../shared/runtime-status';

function RepositoryMonitor({ root }: { root: string }) {
  const [status, setStatus] = useState<RepositoryStatus | null>(null);
  useEffect(() => {
    let current = true;
    let received = false;
    const unsubscribe = window.workspace.onRepositoryStatusChanged((value) => {
      if (value.root === root) { received = true; setStatus(value); }
    });
    void window.workspace.getRepositoryStatus(root).then((value) => {
      if (current && !received) setStatus(value);
    }).catch(() => {});
    return () => { current = false; unsubscribe(); };
  }, [root]);
  if (!status) return null;
  const needsAttention = (state: string) => state === 'blocked' || state === 'error';
  const attention = status.entries.filter(({ state }) => needsAttention(state)).length;
  const updated = status.entries.filter(({ state }) => state === 'updated').length;
  const local = status.entries.filter(({ state }) => state === 'local').length;
  const entries = [...status.entries].sort((a, b) => Number(needsAttention(b.state)) - Number(needsAttention(a.state)));
  return <Popover.Root>
    <Popover.Trigger className="status-button" aria-label="Repositories">
      <GitBranch aria-hidden="true" className="size-3.5" />
      <span>Repos: {status.running ? 'syncing…' : `${updated} up to date${local ? ` · ${local} local` : ''}${attention ? ` · ${attention} need attention` : ''}`}</span>
      {attention > 0 && <TriangleAlert aria-hidden="true" className="size-3.5 text-[var(--warning-indicator)]" />}
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content side="top" sideOffset={5} align="start" aria-label="Repository synchronization" className="status-popover">
        <div className="flex items-center justify-between gap-2 border-b border-border pb-2">
          <h2 className="font-semibold">Repositories</h2>
          <button type="button" className="action inline-flex items-center gap-1.5" disabled={status.running}
            onClick={() => void window.workspace.refreshRepositories(root).catch(() => {})}>
            <RefreshCw aria-hidden="true" className="size-3" />Refresh now
          </button>
        </div>
        <div className="max-h-[50vh] overflow-y-auto">
          {!entries.length && <p className="py-2 text-muted-foreground">{status.running ? 'Finding repositories…' : 'No reference repositories.'}</p>}
          {entries.map((entry) => <div key={entry.name} className="border-b border-border py-2 last:border-0">
            <p className="break-all font-medium">{entry.name}</p>
            <p className="text-muted-foreground">{entry.state}{entry.lastFetched ? ` · Fetched ${new Date(entry.lastFetched).toLocaleString()}` : ''}</p>
            {entry.detail && <p className="text-[var(--warning-indicator)]">{entry.detail}</p>}
          </div>)}
        </div>
        <p className="border-t border-border pt-2 text-muted-foreground">{status.nextCheck ? `Next check: ${new Date(status.nextCheck).toLocaleString()}` : 'Automatic check every hour.'}</p>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}

type Point = { at: number; fps: number | null; cpu: number | null; memory: number };
const percent = (value?: number | null) => value == null ? '—' : `${Math.round(value)}%`;
const memory = (value?: number | null) => value == null ? '—' : value >= 1024 ** 3 ? `${(value / 1024 ** 3).toFixed(1)} GiB` : `${Math.round(value / 1024 ** 2)} MiB`;
const frames = (value?: number | null) => value == null ? '—' : String(Math.round(value));

function History({ points, metric, label }: { points: Point[]; metric: 'fps' | 'cpu' | 'memory'; label: string }) {
  const values = points.flatMap((point) => point[metric] ?? []);
  if (values.length < 2) return <p className="text-muted-foreground">Collecting samples…</p>;
  const max = Math.max(1, ...values);
  const span = Math.max(1, points.at(-1)!.at - points[0].at);
  let last: Point | undefined;
  const path = points.map((point) => {
    const value = point[metric];
    const segment = last && point.at - last.at < 6000 && last[metric] != null ? 'L' : 'M';
    last = point;
    return value == null ? '' : `${segment}${(point.at - points[0].at) / span * 100},${26 - value / max * 24}`;
  }).join(' ');
  return <svg role="img" aria-label={`${label} history`} viewBox="0 0 100 28" preserveAspectRatio="none" className="h-7 w-full text-foreground">
    <path d={path} fill="none" stroke="currentColor" vectorEffect="non-scaling-stroke" />
  </svg>;
}

function PerformanceMonitor() {
  const [sample, setSample] = useState<PerformanceSample>();
  const [points, setPoints] = useState<Point[]>([]);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let animation = 0;
    const visibility = () => {
      const current = ++generation;
      clearTimeout(timer);
      cancelAnimationFrame(animation);
      if (document.hidden) return;
      let started: number | undefined;
      let count = 0;
      let fps: number | null = null;
      const draw = (time: number) => {
        started ??= time;
        if (time - started >= 1800) { fps = count * 1000 / (time - started); started = time; count = 0; }
        count++;
        animation = requestAnimationFrame(draw);
      };
      const poll = async () => {
        try {
          const result = await window.workspace.samplePerformance();
          if (current !== generation) return;
          setSample(result);
          setUnavailable(false);
          const usages = [...Object.values(result.electron), ...(result.pi ? [result.pi] : [])];
          const at = Date.now();
          const cpu = usages.every((usage) => usage.cpu !== null) ? usages.reduce((sum, usage) => sum + (usage.cpu ?? 0), 0) : null;
          const next = { at, fps, cpu, memory: usages.reduce((sum, usage) => sum + usage.memory, 0) };
          setPoints((previous) => [...previous.filter((point) => point.at >= at - 180_000), next].slice(-90));
        } catch { if (current === generation) setUnavailable(true); }
        if (current === generation) timer = setTimeout(() => void poll(), 2000);
      };
      animation = requestAnimationFrame(draw);
      void poll();
    };
    document.addEventListener('visibilitychange', visibility);
    visibility();
    return () => { generation++; clearTimeout(timer); cancelAnimationFrame(animation); document.removeEventListener('visibilitychange', visibility); };
  }, []);
  const current = points.at(-1);
  return <Popover.Root>
    <Popover.Trigger className="status-button" aria-label="Performance monitor"><Activity aria-hidden="true" className="size-3.5" />
      <span className="tabular-nums">FPS {frames(current?.fps)} · CPU {percent(current?.cpu)} · RAM {memory(current?.memory)}</span>
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content side="top" sideOffset={5} align="end" aria-label="Performance details" className="status-popover space-y-2">
        <h2 className="font-semibold">Performance</h2>
        {unavailable && <p role="alert">Resource sampling is unavailable.</p>}
        {sample && ([['Main', sample.electron.main], ['Renderer', sample.electron.renderer], ['Other Electron processes', sample.electron.other], ['Pi in this workspace', sample.pi]] as const).map(([label, usage]) =>
          <p key={label} className="flex justify-between gap-3"><span>{label}{usage && ` (${usage.count})`}</span><span className="text-muted-foreground">{usage ? `${percent(usage.cpu)} · ${memory(usage.memory)}` : 'Unavailable'}</span></p>)}
        {([['UI FPS', 'fps', frames], ['CPU', 'cpu', percent], ['RAM', 'memory', memory]] as const).map(([label, metric, format]) => <div key={metric}>
          <p className="flex justify-between gap-3 border-t border-border pt-1"><span>{label}</span><span>{format(current?.[metric])}</span></p>
          <History points={points} metric={metric} label={label} />
        </div>)}
        <p className="text-muted-foreground">Last 3 minutes. CPU and resident memory cover Electron and sampled Pi processes (not their children or Herdr). Pi CPU is an OS average. FPS counts UI animation callbacks while visible.</p>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}

export function StatusBar({ root, backend, showMetrics }: { root?: string; backend: string; showMetrics: boolean }) {
  return <footer aria-label="Application status" className="flex min-h-7 shrink-0 items-center gap-1 border-t border-border bg-card px-2 text-xs text-muted-foreground">
    <span role="status" className="mr-auto truncate px-1">{backend}</span>
    {root && <RepositoryMonitor key={root} root={root} />}
    {showMetrics && <PerformanceMonitor />}
  </footer>;
}
