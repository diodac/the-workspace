import { Button } from '@/ui/shadcn/button';
import { Input } from '@/ui/shadcn/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/shadcn/popover';
import { ArrowLeft, ArrowRight, ChevronDown, RotateCw, X } from 'lucide-react';
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { BrowserCommand, BrowserScope, BrowserState } from '../../shared/browser';
import { ModuleReference } from '../layout/module-reference';
import { useNativeSurface } from '../ui/use-native-surface';
import { displayError } from './display-error';

export type BrowserPiChoice = { moduleId: string; attachment: string; label: string };
export type BrowserTabInfo = Pick<BrowserState, 'title' | 'loading'>;

const toolbarButton = 'h-[26px] rounded-md px-2.5 text-muted-foreground hover:text-accent-foreground';
const shareDescription = 'Share this card without stopping access to other cards. Use Stop sharing on this card to revoke access.';

function BrowserSharePicker({ terminals, disabled, onShare }: {
  terminals: readonly BrowserPiChoice[]; disabled: boolean; onShare(attachment: string): void;
}) {
  const [open, setOpen] = useState(false);
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button type="button" variant="compact-outline" size="status" className={`${toolbarButton} gap-1`} disabled={disabled} title={shareDescription} aria-description={shareDescription}>
        Share with Pi <ChevronDown className="size-3" aria-hidden="true" />
      </Button>
    </PopoverTrigger>
    <PopoverContent unstyled aria-label="Choose Pi terminal" align="end" sideOffset={4} collisionPadding={8}
      className="zone-module-picker max-h-[var(--radix-popover-content-available-height)] max-w-[min(20rem,var(--radix-popover-content-available-width))] overflow-y-auto">
      {terminals.map(({ moduleId, attachment, label }) => <ModuleReference key={moduleId} moduleId={moduleId}>
        {(events) => <button {...events} type="button" className="zone-module-option break-words" onClick={() => {
          onShare(attachment);
          setOpen(false);
        }}>{label}</button>}
      </ModuleReference>)}
    </PopoverContent>
  </Popover>;
}

export function BrowserView({ root, taskId, id, visible, piTerminals, initialUrl, onNavigate, onTabInfo }: BrowserScope & {
  visible: boolean; piTerminals: readonly BrowserPiChoice[]; initialUrl?: string; onNavigate(url: string): void; onTabInfo(info?: BrowserTabInfo): void;
}) {
  const scope = useMemo(() => ({ root, taskId, id }), [root, taskId, id]);
  const [state, setState] = useState<BrowserState>();
  const [address, setAddress] = useState(initialUrl ?? '');
  const pendingUrl = useRef(initialUrl);
  const reportNavigation = useEffectEvent(onNavigate);
  const reportTabInfo = useEffectEvent(onTabInfo);
  const [error, setError] = useState<string>();
  const [sharing, setSharing] = useState(false);
  const canShare = Boolean(state?.url && !state.loading && piTerminals.length && !sharing);
  const sharingWith = piTerminals.find(({ attachment }) => attachment === state?.sharedAttachment);
  const sharingDescription = `${sharingWith ? `Shared with ${sharingWith.label}` : 'Shared with Pi'} · access continues in the background. Stop sharing revokes only this card.`;
  const addressField = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    let mounted = true;
    let lastUrl = '';
    let lastTitle = '';
    let wasLoading = false;
    const unsubscribe = window.workspace.onBrowserChanged((next) => {
      if (next.id !== scope.id) return;
      setState(next);
      if (next.title !== lastTitle || next.loading !== wasLoading) {
        lastTitle = next.title;
        wasLoading = next.loading;
        reportTabInfo({ title: lastTitle, loading: wasLoading });
      }
      if (next.url !== lastUrl) {
        lastUrl = next.url;
        if (next.url) reportNavigation(next.url);
        if (next.url && document.activeElement !== addressField.current) setAddress(next.url);
      }
    });
    void window.workspace.browserCommand(scope, { action: 'mount' }).catch((error: unknown) => {
      if (mounted) setError(displayError(error));
    });
    return () => {
      mounted = false;
      unsubscribe();
      reportTabInfo();
      void window.workspace.browserCommand(scope, { action: 'unmount' }).catch(() => {});
    };
  }, [scope]);
  const surface = useNativeSurface(visible, (bounds) => {
    void window.workspace.browserCommand(scope, { action: 'place', bounds }).catch(() => {});
  });

  useEffect(() => {
    if (!visible || !pendingUrl.current) return;
    const url = pendingUrl.current;
    let active = true;
    // StrictMode mounts, cleans up and remounts effects. Do not consume the
    // restored address or navigate the native view that cleanup is closing.
    queueMicrotask(() => {
      if (!active) return;
      pendingUrl.current = undefined;
      void window.workspace.browserCommand(scope, { action: 'navigate', url }).catch((error: unknown) => {
        if (active) setError(displayError(error));
      });
    });
    return () => { active = false; };
  }, [scope, visible]);

  async function run(command: BrowserCommand) {
    setError(undefined);
    try { await window.workspace.browserCommand(scope, command); }
    catch (error) { setError(displayError(error)); }
  }

  function share(attachment: string) {
    setSharing(true);
    void run({ action: 'share', attachment }).finally(() => setSharing(false));
  }

  const message = error ?? state?.error;
  return <section aria-label="Workspace Browser" className="flex min-h-0 min-w-0 flex-1 flex-col">
    <form className="flex min-w-0 flex-wrap items-center gap-1.5 border-b border-border p-2" onSubmit={(event) => {
      event.preventDefault();
      addressField.current?.blur();
      void run({ action: 'navigate', url: address });
    }}>
      <Button type="button" variant="compact-outline" size="status" className={toolbarButton} aria-label="Back" title="Back" disabled={!state?.canGoBack} onClick={() => void run({ action: 'back' })}>
        <ArrowLeft aria-hidden="true" />
      </Button>
      <Button type="button" variant="compact-outline" size="status" className={toolbarButton} aria-label="Forward" title="Forward" disabled={!state?.canGoForward} onClick={() => void run({ action: 'forward' })}>
        <ArrowRight aria-hidden="true" />
      </Button>
      <Input ref={addressField} aria-label="Browser address" className="h-[30px] min-w-24 flex-1 rounded border-border bg-background px-2 text-sm dark:bg-background"
        spellCheck={false} autoComplete="off" placeholder="http://localhost:3000" value={address} maxLength={2048}
        onChange={(event) => setAddress(event.target.value)} />
      <Button type="submit" variant="compact-outline" size="status" className={toolbarButton} aria-label="Go" title="Go" disabled={!address.trim()}>
        <ArrowRight aria-hidden="true" />
      </Button>
      <Button type="button" variant="compact-outline" size="status" className={toolbarButton}
        aria-label={state?.loading ? 'Stop loading' : 'Reload'} title={state?.loading ? 'Stop loading' : 'Reload'}
        disabled={!state?.loading && !address.trim()} onClick={() => void run(state?.loading
          ? { action: 'cancel' }
          : state?.url ? { action: 'reload' } : { action: 'navigate', url: address })}>
        {state?.loading ? <X aria-hidden="true" /> : <RotateCw aria-hidden="true" />}
      </Button>
      {state?.sharedAttachment
        ? <ModuleReference moduleId={sharingWith?.moduleId}>
          {(events) => <Button {...events} type="button" variant="compact-outline" size="status" className={toolbarButton} title={sharingDescription} aria-description={sharingDescription}
            onClick={() => void run({ action: 'stop' })}>Stop sharing</Button>}
        </ModuleReference>
        : piTerminals.length > 1 ? <BrowserSharePicker terminals={piTerminals} disabled={!canShare} onShare={share} />
        : <Button type="button" variant="compact-outline" size="status" className={toolbarButton} disabled={!canShare}
          title={shareDescription} aria-description={shareDescription} onClick={() => { if (piTerminals[0]) share(piTerminals[0].attachment); }}>Share with Pi</Button>}
    </form>
    {message && <p role="alert" className="px-2 py-1 text-xs text-destructive">{message}</p>}
    <div ref={surface} className="min-h-0 min-w-0 flex-1" data-browser-surface>
      {!state?.url && <p className="p-3 text-sm text-muted-foreground">{state?.loading ? 'Loading…' : 'Enter a web address to preview a page here.'}</p>}
    </div>
  </section>;
}
