import { Bell, Flame, Info, TriangleAlert, X } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { formatLocalDateTime } from '../../shared/local-date-time';
import { alertLevels, type AlertLevel, type PiAlertNavigation, type PiAlertsUpdate } from '../../shared/pi-alerts';
import { tagColor, tagPreset } from '../../shared/tag-palette';
import { Button } from '../ui/shadcn/button';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/shadcn/popover';
import { TitlebarShortcut } from '../ui/titlebar-shortcut';
import { displayError } from './display-error';

const severityIcons = { info: Info, warning: TriangleAlert, critical: Flame };
const bannerButton = 'rounded-md border-current text-inherit hover:bg-transparent hover:text-inherit hover:opacity-75 focus-visible:border-current focus-visible:ring-current/50';

function severityStyle(level: AlertLevel) {
  if (level === 'info') return { color: 'light-dark(var(--color-neutral-900), white)' };
  const warning = level === 'warning';
  const palette = tagPreset(warning ? 'warning' : 'danger');
  const lightAccent = warning ? 'var(--warning-indicator)' : tagColor('red-600');
  const borderColor = `light-dark(${lightAccent}, ${palette.darkBorder})`;
  return { color: `light-dark(${palette.lightText}, ${palette.darkText})`,
    backgroundColor: `light-dark(${palette.lightBackground}, ${palette.darkBackground})`, borderColor };
}

function severityIconColor(level: AlertLevel) {
  if (level === 'warning') return 'var(--warning-indicator)';
  const style = severityStyle(level);
  return level === 'critical' ? style.borderColor : style.color;
}

export function usePiAlerts(root: string | undefined, navigate: (id: string) => Promise<string | undefined>) {
  const [snapshot, setSnapshot] = useState<PiAlertsUpdate>();
  const [panel, setPanel] = useState(false);
  const [banners, setBanners] = useState<ReadonlySet<string>>(() => new Set());
  const navigating = useRef(false);
  const [notice, setNotice] = useState<string>();
  const handled = useRef<number>(0);
  const current = useRef(0);
  const reveal = useEffectEvent((id: string) => { void open(id); });

  async function open(id: string) {
    const generation = ++current.current;
    navigating.current = true;
    setPanel(false);
    dismissBanner(id);
    setNotice(undefined);
    try {
      const message = await navigate(id);
      if (current.current === generation) setNotice(message);
    } catch (error) {
      if (current.current === generation) setNotice(displayError(error));
    }
  }

  function dismissBanner(id: string) {
    setBanners(previous => previous.has(id) ? new Set([...previous].filter(value => value !== id)) : previous);
  }

  useEffect(() => {
    if (!root) return;
    let active = true;
    let revision = -1;
    function accept(update: PiAlertsUpdate) {
      if (!active || update.root !== root || update.revision <= revision) return;
      revision = update.revision;
      setSnapshot(update);
      setBanners(previous => {
        const next = new Set(update.alerts.filter(alert => alert.level !== 'info' && (previous.has(alert.id) || update.presentation?.id === alert.id)).map(alert => alert.id));
        return next.size === previous.size && [...next].every(id => previous.has(id)) ? previous : next;
      });
    }
    const unsubscribe = window.workspace.onPiAlertsChanged(accept);
    void window.workspace.getPiAlerts(root).then(accept).catch(console.error);
    return () => { active = false; current.current++; unsubscribe(); };
  }, [root]);
  useEffect(() => {
    const request = snapshot?.open;
    if (!request || handled.current >= request.sequence) return;
    handled.current = request.sequence;
    reveal(request.id);
  }, [snapshot?.open]);
  const alerts = snapshot?.alerts ?? [];
  const unread = alerts.filter(alert => alert.unread);
  const highest = alertLevels.findLast(level => unread.some(alert => alert.level === level));
  const visible = alerts.filter(alert => banners.has(alert.id));
  const bell = root && <Popover open={panel} onOpenChange={open => {
    if (open) navigating.current = false;
    setPanel(open);
  }}>
    <PopoverTrigger asChild>
      <TitlebarShortcut count={unread.length} className="app-alert-bell"
        aria-label={unread.length ? `Agent alerts (${unread.length} unread)` : 'Agent alerts'} data-severity={highest}>
        <Bell size={16} className="app-alert-bell-icon" aria-hidden="true" fill={highest ? 'currentColor' : 'none'} />
      </TitlebarShortcut>
    </PopoverTrigger>
    <PopoverContent unstyled aria-label="Agent alerts" align="start" sideOffset={5} collisionPadding={8} className="status-popover w-[500px]"
      onCloseAutoFocus={event => { if (navigating.current) event.preventDefault(); }}>
      <section aria-label="Agent alerts" className="space-y-2">
        <header className="flex items-center justify-between gap-2"><h2 className="text-sm font-semibold">Agent alerts</h2>
          <Button type="button" variant="compact-outline" size="status" className="h-[26px] rounded-md px-2.5 text-muted-foreground hover:text-accent-foreground" disabled={!unread.length} onClick={() => {
            if (root) void window.workspace.markPiAlertsRead(root).catch(error => setNotice(displayError(error)));
          }}>Mark all as read</Button>
        </header>
        {alerts.length ? <ul className="max-h-[min(50vh,24rem)] space-y-1 overflow-auto">{alerts.map(alert => {
          const SeverityIcon = severityIcons[alert.level];
          const critical = alert.level === 'critical';
          return <li key={alert.id}>
            <button type="button" data-unread={alert.unread} className="flex w-full cursor-pointer items-center gap-3 rounded-md px-3 py-2 text-left text-xs data-[unread=true]:bg-muted hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring" onClick={() => void open(alert.id)}>
              <SeverityIcon className="size-4 shrink-0" aria-hidden="true" fill={critical ? 'currentColor' : 'none'}
                style={{ color: severityIconColor(alert.level) }} />
              <span className="min-w-0 flex-1">
                <span className="sr-only">{alert.level}{alert.unread ? ' · Unread' : ''} </span>
                <span className="flex flex-wrap items-baseline gap-x-2">
                  <strong className="wrap-anywhere">{alert.title}</strong>{alert.count > 1 && <span className="text-muted-foreground">{alert.count} reports</span>}
                  <time className="ml-auto text-muted-foreground" dateTime={new Date(alert.updatedAt).toISOString()}>{formatLocalDateTime(alert.updatedAt)}</time>
                </span>
                <span className="block wrap-anywhere text-muted-foreground">{alert.message}</span>
              </span>
            </button>
          </li>;
        })}</ul> : <p className="py-2 text-xs text-muted-foreground">No alerts yet.</p>}
      </section>
    </PopoverContent>
  </Popover>;
  const content = <>
    {visible.length > 0 && <section aria-label="Active alerts" className="max-h-[30vh] shrink-0 overflow-auto">
      {visible.map(alert => <div key={alert.id} data-alert-banner={alert.level} style={severityStyle(alert.level)} className="flex items-center gap-3 border-b px-4 py-2 text-sm">
        <div role={alert.level === 'critical' ? 'alert' : 'status'} className="min-w-0 flex-1 wrap-anywhere">
          <strong className="capitalize">{alert.level}: {alert.title}</strong><p className="text-xs">{alert.message}</p>
        </div>
        <Button type="button" variant="compact-ghost" size="status" className={`${bannerButton} h-[26px] font-medium`} onClick={() => void open(alert.id)}>Go to source</Button>
        <Button type="button" variant="compact-ghost" size="icon-xs" className={`${bannerButton} w-8`} aria-label="Dismiss alert banner" onClick={() => dismissBanner(alert.id)}><X aria-hidden="true" className="size-3.5" /></Button>
      </div>)}
    </section>}
    {notice && <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-4 py-2 text-xs">
      <p role="status">{notice}</p><Button type="button" variant="compact-outline" size="icon-xs" className="w-9 rounded-md text-muted-foreground hover:text-accent-foreground" aria-label="Dismiss alert status" onClick={() => setNotice(undefined)}><X aria-hidden="true" className="size-3.5" /></Button>
    </div>}
  </>;
  return { bell, content };
}
