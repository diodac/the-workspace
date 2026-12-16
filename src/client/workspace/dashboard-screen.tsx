import { Globe, Search } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import { isTerminalKey, type SessionActivity, type TaskSummary } from '../../shared/desktop-api';
import { screenTabKey } from '../../shared/screen-tabs';
import { useZoneLayout, type ZoneLayoutState } from '../layout/use-zone-layout';
import { ZoneLayout } from '../layout/zone-layout';
import { decodeZoneTree, persistedZoneLayout } from '../layout/zone-layout-storage';
import { addModule, createZone, findZone } from '../layout/zone-tree';
import { Button } from '../ui/shadcn/button';
import { Empty, EmptyContent, EmptyDescription } from '../ui/shadcn/empty';
import { Input } from '../ui/shadcn/input';
import { Label } from '../ui/shadcn/label';
import { DashboardCard } from './dashboard-card';
import { FileBrowser } from './file-browser';
import { HtmlBrowser, htmlBrowserTitle, openHtmlBrowser, type HtmlBrowserModule } from './html-browser';
import { readFilePreviews, type FilePreviews } from './preview-history';
import { useFilePreviews } from './workspace-previews';

const choices = [
  { value: 'tasks', label: 'Show Tasks' },
  { value: 'files', label: 'Browse files' },
] as const;
type DashboardModule = typeof choices[number]['value'] | HtmlBrowserModule;
type DashboardLayout = ZoneLayoutState<DashboardModule> & { filePreviews: FilePreviews };
const titles: Record<Exclude<DashboardModule, HtmlBrowserModule>, string> = { tasks: 'Tasks', files: 'Files' };
const isDashboardModule = (value: unknown): value is DashboardModule => choices.some((choice) => choice.value === value);
const layoutKey = (root: string) => `workspace-dashboard-layout:v1:${root}`;
const pinsKey = (root: string) => `workspace-pins:${root}`;

function restoreLayout(key: string): DashboardLayout {
  try {
    const raw = localStorage.getItem(key);
    if (raw && raw.length <= 256 * 1024) {
      const { tree: saved, maximizedZone, filePreviews } = JSON.parse(raw);
      const tree = decodeZoneTree(saved, isTerminalKey, isDashboardModule, 'inbox');
      if (tree) return { tree, filePreviews: readFilePreviews(tree, filePreviews), maximizedZone: findZone(tree, ({ id }) => id === maximizedZone)?.id };
    }
  } catch { /* Unavailable or invalid storage falls back to a fresh layout. */ }
  return { tree: createZone(crypto.randomUUID(), { id: crypto.randomUUID(), value: 'tasks' }), filePreviews: {} };
}

function readPins(root: string): string[] {
  try {
    const pins: unknown = JSON.parse(localStorage.getItem(pinsKey(root)) ?? '[]');
    return Array.isArray(pins) ? pins.filter((id): id is string => typeof id === 'string') : [];
  } catch { return []; }
}

type TaskCatalogProps = {
  root: string;
  tasks: readonly TaskSummary[];
  rules: ComponentProps<typeof DashboardCard>['rules'];
  activity: ReadonlyMap<string, readonly SessionActivity[]>;
  openTask(id: string): void;
};

function TasksModule({ root, tasks, rules, activity, openTask, pinned, togglePin }: TaskCatalogProps & {
  pinned: ReadonlySet<string>;
  togglePin(id: string): void;
}) {
  const [query, setQuery] = useState('');
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = tasks.filter((task) => {
    const text = [task.title, task.id, ...task.tags].join(' ').toLowerCase();
    return terms.every((term) => text.includes(term));
  }).sort((a, b) => Number(pinned.has(b.id)) - Number(pinned.has(a.id)));

  return <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-5">
    <p className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{root}</p>
    {tasks.length > 0 && <div className="mt-4 flex flex-wrap items-center gap-3">
      <Label className="w-full max-w-sm rounded-md border border-border px-2.5 font-normal focus-within:border-ring">
        <Search aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <Input type="search" aria-label="Find tasks" data-task-search placeholder="Find by name, ID or tag" value={query}
          className="rounded-none border-0 px-0 py-1.5 text-sm focus-visible:ring-0 dark:bg-transparent"
          onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => {
            if (event.key === 'Escape') { event.preventDefault(); setQuery(''); }
            if (event.key === 'Enter' && matches.length === 1) { event.preventDefault(); openTask(matches[0].id); }
          }} />
      </Label>
      {terms.length > 0 && <span role="status" className="text-xs text-muted-foreground">{matches.length} of {tasks.length} tasks</span>}
    </div>}
    {matches.length === 0 ? <Empty className="mt-5 items-start gap-0 rounded-none p-0 text-left text-wrap">
      <EmptyDescription className="leading-5">{terms.length ? 'No matching tasks.' : 'No active tasks.'}</EmptyDescription>
    </Empty> : (
      <ul aria-label="Workspace tasks" className="mt-6 grid grid-cols-[repeat(auto-fill,minmax(min(21rem,100%),1fr))] gap-4">
        {matches.map(task => <DashboardCard key={task.id} task={task} rules={rules} agents={activity.get(screenTabKey({ kind: 'task', id: task.id }))}
          pinned={pinned.has(task.id)} open={() => openTask(task.id)} togglePin={() => togglePin(task.id)} />)}
      </ul>
    )}
  </div>;
}

export function DashboardScreen({ active, ...catalog }: TaskCatalogProps & { active: boolean }) {
  const { root, tasks } = catalog;
  const host = useRef<HTMLDivElement>(null);
  const key = layoutKey(root);
  const [layout, setLayout] = useState(() => restoreLayout(key));
  const [saveFailed, setSaveFailed] = useState(false);
  const { controls, setTree, showPreview } = useZoneLayout<DashboardModule, DashboardLayout>(setLayout);
  const previews = useFilePreviews(key, setLayout);
  const [pins, setPins] = useState(() => readPins(root));
  const pinned = useMemo(() => new Set(pins), [pins]);
  const activeTasks = useMemo(() => tasks.filter(task => !task.archived), [tasks]);

  useLayoutEffect(() => {
    try {
      const saved = persistedZoneLayout(layout, value => value !== 'html-browser');
      localStorage.setItem(key, JSON.stringify({ ...saved, filePreviews: readFilePreviews(saved.tree, layout.filePreviews) }));
      setSaveFailed(false);
    } catch { setSaveFailed(true); }
  }, [key, layout]);

  useEffect(() => {
    try { localStorage.setItem(pinsKey(root), JSON.stringify(pins)); } catch { /* Pins remain usable in this window. */ }
  }, [root, pins]);

  useEffect(() => {
    if (!active) return;
    function focusSearch(event: KeyboardEvent) {
      if (event.defaultPrevented || event.key.toLowerCase() !== 'f' || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      const searches = Array.from(host.current?.querySelectorAll<HTMLInputElement>('[data-task-search]') ?? [])
        .filter((input) => !input.closest('[hidden], [inert]'));
      const focusedZone = document.activeElement?.closest('[data-zone-id]');
      const search = (focusedZone && searches.find((input) => focusedZone.contains(input))) || searches[0];
      if (!search) return;
      event.preventDefault();
      search.focus();
      search.select();
    }
    window.addEventListener('keydown', focusSearch);
    return () => window.removeEventListener('keydown', focusSearch);
  }, [active]);

  function add(zoneId: string, value: DashboardModule) {
    const id = crypto.randomUUID();
    setTree((tree) => addModule(tree, zoneId, { id, value }));
  }

  return <div ref={host} className="flex min-h-0 flex-1 flex-col">
    {saveFailed && <p role="status" className="px-2 text-xs text-muted-foreground">Could not save this screen layout.</p>}
    {previews.error && <p role="status" className="px-2 text-xs text-muted-foreground">{previews.error}</p>}
    <ZoneLayout tree={layout.tree} maximizedZone={layout.maximizedZone} {...controls} moduleChoices={choices} onAddModule={add}
      showTabMenu={(x, y, canDetach, attachment) => window.workspace.showTabMenu(root, x, y, canDetach, attachment)}
      moduleTitle={(module, _, state) => module === 'html-browser' ? htmlBrowserTitle(state) : titles[module]}
      renderTabIcon={({ value }) => value === 'html-browser' ? <Globe size={14} aria-hidden="true" /> : null}
      renderEmpty={(id) => <Empty className="items-start justify-start gap-0 p-4">
        <EmptyContent className="max-w-full flex-row flex-wrap gap-2">
          {choices.map(({ value, label }) => <Button key={value} type="button" variant="compact-outline" size="status"
            className="h-auto rounded-md px-2.5 py-1 text-muted-foreground hover:text-accent-foreground" onClick={() => add(id, value)}>{label}</Button>)}
        </EmptyContent>
      </Empty>}
      renderModule={(module, { moduleId, zoneId, selected, state }) => {
        if (module === 'files') return <FileBrowser root={root} taskId={null} selected={layout.filePreviews[moduleId]}
          onSelect={(path) => previews.selectFile(moduleId, path)} onOpenHtml={path => openHtmlBrowser(showPreview, moduleId, path)} toolbarEnd={previews.menu(moduleId)} />;
        if (module === 'html-browser') return <HtmlBrowser root={root} state={state} visible={active && selected && (!layout.maximizedZone || layout.maximizedZone === zoneId)} />;
        return <TasksModule {...catalog} tasks={activeTasks} pinned={pinned}
          togglePin={(id) => setPins(current => current.includes(id) ? current.filter(pin => pin !== id) : [...current, id])} />;
      }} />
  </div>;
}
