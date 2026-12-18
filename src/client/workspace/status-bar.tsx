import { Button } from '@/ui/shadcn/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/shadcn/popover';
import { Activity, RefreshCw, Terminal, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { PerformanceSample, PiSessionSample, RepositoryStatus } from '../../shared/runtime-status';
import { formatLocalDateTime } from '../../shared/local-date-time';
import { JiraSyncMonitor } from './jira-sync-monitor';
import { BrandMark } from '../ui/brand-marks';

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
  const needsAttention = (state: string) => state === 'blocked' || state === 'error' || state === 'update available';
  const attention = status.entries.some(({ state }) => needsAttention(state));
  const updates = status.entries.filter(({ state }) => state === 'update available').length;
  const summary = updates ? `${updates} fork update${updates === 1 ? '' : 's'}` : status.running ? 'syncing…' : attention ? null : 'up to date';
  const entries = [...status.entries].sort((a, b) => Number(needsAttention(b.state)) - Number(needsAttention(a.state)));
  return <Popover>
    <PopoverTrigger asChild>
      <Button type="button" variant="compact-ghost" size="status" aria-label="Repositories" title="Repositories"
        aria-description={[summary, attention ? 'Some repositories need attention.' : null].filter(Boolean).join('. ')}>
        <BrandMark brand="git" />
        {summary && <span>{summary}</span>}
        {attention && <TriangleAlert aria-hidden="true" className="text-[var(--warning-indicator)]" />}
      </Button>
    </PopoverTrigger>
    <PopoverContent unstyled side="top" sideOffset={5} align="start" aria-label="Repository synchronization" className="status-popover">
      <div className="flex items-center justify-between gap-2 border-b border-border pb-2">
        <h2 className="font-semibold">Repositories</h2>
        <Button type="button" variant="compact-outline" size="status" disabled={status.running}
          onClick={() => void window.workspace.refreshRepositories(root).catch(() => {})}>
          <RefreshCw aria-hidden="true" />Refresh now
        </Button>
      </div>
      <div className="max-h-[50vh] overflow-y-auto">
        {!entries.length && <p className="py-2 text-muted-foreground">{status.running ? 'Finding repositories…' : 'No reference repositories.'}</p>}
        {entries.map((entry) => <div key={entry.name} className="border-b border-border py-2 last:border-0">
          <p className="break-all font-medium">{entry.name}</p>
          <p className="text-muted-foreground">{entry.state}{entry.lastFetched ? ` · Fetched ${formatLocalDateTime(entry.lastFetched)}` : ''}</p>
          {entry.detail && <p className={entry.state === 'current' ? 'text-muted-foreground' : 'text-[var(--warning-foreground)]'}>{entry.detail}</p>}
        </div>)}
      </div>
      <p className="border-t border-border pt-2 text-muted-foreground">{status.nextCheck ? `Next check: ${formatLocalDateTime(status.nextCheck)}` : 'Automatic check every hour.'}</p>
    </PopoverContent>
  </Popover>;
}

type Point = { at: number; fps: number | null; cpu: number | null; appMemory: number; piMemory: number | null };
const percent = (value?: number | null) => value == null ? '—' : `${Math.round(value)}%`;
const memory = (value?: number | null) => value == null ? '—' : value >= 1024 ** 3 ? `${(value / 1024 ** 3).toFixed(1)} GiB` : `${Math.round(value / 1024 ** 2)} MiB`;
const frames = (value?: number | null) => value == null ? '—' : String(Math.round(value));

function History({ points, metric, label }: { points: Point[]; metric: Exclude<keyof Point, 'at'>; label: string }) {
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

function PiSessionMonitor({ sessions, unavailable }: { sessions?: PiSessionSample[]; unavailable: boolean }) {
  const detached = sessions?.filter(({ attached }) => !attached).sort((a, b) => (b.memory ?? -1) - (a.memory ?? -1));
  return <Popover>
    <PopoverTrigger asChild>
      <Button type="button" variant="compact-ghost" size="status" aria-label="Pi sessions">
        <Terminal aria-hidden="true" />
        <span>Pi: {unavailable || !sessions || !detached ? '—' : `${sessions.length - detached.length} attached · ${detached.length} detached`}</span>
      </Button>
    </PopoverTrigger>
    <PopoverContent unstyled side="top" sideOffset={5} align="end" aria-label="Pi session details" className="status-popover space-y-2">
      <h2 className="font-semibold">Detached Pi sessions</h2>
      {unavailable ? <p role="alert">Could not sample Pi sessions.</p> : !detached
        ? <p className="text-muted-foreground">Collecting samples…</p> : detached.length === 0
          ? <p className="text-muted-foreground">No detached Pi sessions.</p>
          : <ul className="max-h-[50vh] overflow-y-auto">
            {detached.map(({ address, context, state, memory: rss, pid }) => <li key={pid}
              className="flex items-start justify-between gap-3 border-b border-border py-2 last:border-0">
              <div className="min-w-0">
                <p className="break-all font-medium">{context.kind === 'task' ? context.id : 'Workspace tab'}</p>
                <p className="text-muted-foreground">{address} · {state}</p>
              </div>
              <span className="shrink-0 tabular-nums text-muted-foreground">{memory(rss)}</span>
            </li>)}
          </ul>}
      <p className="text-muted-foreground">Counts Pi sessions observed by this app, including background tabs. Memory is per-process RSS.</p>
    </PopoverContent>
  </Popover>;
}

function RuntimeMonitors({ showPi, showMetrics }: { showPi: boolean; showMetrics: boolean }) {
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
          if (showMetrics) {
            const electron = Object.values(result.electron);
            const usages = [...electron, ...(result.pi ? [result.pi] : [])];
            const at = Date.now();
            const cpu = usages.every((usage) => usage.cpu !== null) ? usages.reduce((sum, usage) => sum + (usage.cpu ?? 0), 0) : null;
            const next = { at, fps, cpu, appMemory: electron.reduce((sum, usage) => sum + usage.memory, 0), piMemory: result.pi?.memory ?? null };
            setPoints((previous) => [...previous.filter((point) => point.at >= at - 180_000), next].slice(-90));
          }
        } catch { if (current === generation) setUnavailable(true); }
        if (current === generation) timer = setTimeout(() => void poll(), showMetrics ? 2000 : 5000);
      };
      if (showMetrics) animation = requestAnimationFrame(draw);
      void poll();
    };
    document.addEventListener('visibilitychange', visibility);
    visibility();
    return () => { generation++; clearTimeout(timer); cancelAnimationFrame(animation); document.removeEventListener('visibilitychange', visibility); };
  }, [showMetrics]);
  return <>
    {showPi && <PiSessionMonitor sessions={sample?.piSessions} unavailable={unavailable} />}
    {showMetrics && <PerformanceMonitor sample={sample} points={points} unavailable={unavailable} />}
  </>;
}

function PerformanceMonitor({ sample, points, unavailable }: { sample?: PerformanceSample; points: Point[]; unavailable: boolean }) {
  const current = points.at(-1);
  return <Popover>
    <PopoverTrigger asChild>
      <Button type="button" variant="compact-ghost" size="status" className="min-w-0 shrink" aria-label="Performance monitor">
        <Activity aria-hidden="true" />
        <span className="truncate tabular-nums">FPS {frames(current?.fps)} · CPU {percent(current?.cpu)} · RAM App {memory(current?.appMemory)} | Pi {memory(current?.piMemory)}</span>
      </Button>
    </PopoverTrigger>
    <PopoverContent unstyled side="top" sideOffset={5} align="end" aria-label="Performance details" className="status-popover space-y-2">
      <h2 className="font-semibold">Performance</h2>
      {unavailable && <p role="alert">Resource sampling is unavailable.</p>}
      {sample && ([['Main', sample.electron.main], ['Renderer', sample.electron.renderer], ['Other Electron processes', sample.electron.other], ['Pi in this workspace', sample.pi]] as const).map(([label, usage]) =>
        <p key={label} className="flex justify-between gap-3"><span>{label}{usage && ` (${usage.count})`}</span><span className="text-muted-foreground">{usage ? `${percent(usage.cpu)} · ${memory(usage.memory)}` : 'Unavailable'}</span></p>)}
      {([['UI FPS', 'fps', frames], ['CPU', 'cpu', percent], ['App RAM', 'appMemory', memory], ['Pi RAM', 'piMemory', memory]] as const).map(([label, metric, format]) => <div key={metric}>
        <p className="flex justify-between gap-3 border-t border-border pt-1"><span>{label}</span><span>{format(current?.[metric])}</span></p>
        <History points={points} metric={metric} label={label} />
      </div>)}
      <p className="text-muted-foreground">Last 3 minutes. App RAM covers Electron; Pi RAM covers sampled sessions in this workspace, including detached ones. CPU covers both groups, not Herdr or Pi child processes. Pi CPU is an OS average. FPS counts UI animation callbacks while visible.</p>
    </PopoverContent>
  </Popover>;
}

export function StatusBar({ root, backend, showMetrics }: { root?: string; backend: string; showMetrics: boolean }) {
  return <footer aria-label="Application status" className="flex min-h-7 shrink-0 items-center gap-1 border-t border-border bg-card px-2 text-xs text-muted-foreground">
    <span role="status" className="mr-auto truncate px-1">{backend}</span>
    {root && <RepositoryMonitor key={root} root={root} />}
    {root && <JiraSyncMonitor key={`jira:${root}`} root={root} />}
    {(root || showMetrics) && <RuntimeMonitors key={root} showPi={Boolean(root)} showMetrics={showMetrics} />}
  </footer>;
}
