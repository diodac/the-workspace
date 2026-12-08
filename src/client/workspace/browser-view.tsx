import { Button } from '@/ui/shadcn/button';
import { Input } from '@/ui/shadcn/input';
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/ui/shadcn/popover';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/ui/shadcn/tabs';
import { ArrowLeft, ArrowRight, ChevronDown, ExternalLink, Globe, RotateCw, Search, SquareArrowOutUpRight, X } from 'lucide-react';
import { useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { browserPopupBarHeight, browserUrl, type BrowserCommand, type BrowserLinkIntent, type BrowserPopupCommand, type BrowserScope, type BrowserState } from '../../shared/browser';
import { ModuleReference } from '../layout/module-reference';
import { useNativeSurface } from '../ui/use-native-surface';
import { browserAddressBar, browserAddressControls, createBrowserAddressNavigation, initialBrowserAddress } from './browser-address-bar';
import { BrowserHistoryPicker, browserHistoryAvailable, browserSuggestions, useBrowserHistory } from './browser-history';
import { findAriaShortcut, findShortcut, useBrowserFind } from './browser-find';
import { displayError } from './display-error';

export type BrowserPiChoice = { moduleId: string; attachment: string; label: string };
export type BrowserTabInfo = Pick<BrowserState, 'title' | 'loading'>;

const toolbarButton = 'h-[26px] rounded-md px-2.5 text-muted-foreground hover:text-accent-foreground';
const browserTab = 'flex h-7 min-w-0 items-center gap-1.5 rounded px-2 text-xs text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-ring data-[state=active]:bg-background data-[state=active]:font-semibold data-[state=active]:text-foreground data-[state=active]:shadow-sm';
const openExternallyLabel = 'Open in default browser';
const shareDescription = 'Share this card without stopping access to other cards. Use Stop sharing on this card to revoke access.';

function BrowserSharePicker({ terminals, disabled, onShare, overlayKey, initiallyOpen = false }: {
  terminals: readonly BrowserPiChoice[]; disabled: boolean; onShare(attachment: string): void; overlayKey: string; initiallyOpen?: boolean;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button type="button" variant="compact-outline" size="status" className={`${toolbarButton} gap-1`} disabled={disabled} title={shareDescription} aria-description={shareDescription}>
        Share with Pi <ChevronDown className="size-3" aria-hidden="true" />
      </Button>
    </PopoverTrigger>
    <PopoverContent unstyled data-browser-share-picker={overlayKey} aria-label="Choose Pi terminal" align="end" sideOffset={4} collisionPadding={8}
      className="zone-module-picker max-h-[var(--radix-popover-content-available-height)] max-w-[min(20rem,var(--radix-popover-content-available-width))] overflow-y-auto">
      {terminals.map(({ moduleId, attachment, label }) => <ModuleReference key={moduleId} moduleId={moduleId}>
        {(events) => <button {...events} type="button" disabled={disabled} className="zone-module-option break-words" onClick={event => {
          if (!event.isTrusted) return;
          onShare(attachment);
          setOpen(false);
        }}>{label}</button>}
      </ModuleReference>)}
    </PopoverContent>
  </Popover>;
}

export function BrowserView({ root, taskId, workspaceTabId, id, visible, piTerminals, initialUrl, takeLink, onNavigate, onTabInfo, requested, onRequestResult }: BrowserScope & {
  visible: boolean; piTerminals: readonly BrowserPiChoice[]; initialUrl?: string; takeLink?(id: string): BrowserLinkIntent | undefined;
  onNavigate(url: string): void; onTabInfo(info?: BrowserTabInfo): void;
  requested?: boolean; onRequestResult?(mounted: boolean): void;
}) {
  const scope: BrowserScope = useMemo(() => taskId !== undefined ? { root, taskId, id } : { root, workspaceTabId: workspaceTabId!, id }, [root, taskId, workspaceTabId, id]);
  const [state, setState] = useState<BrowserState>();
  const [addressBar, dispatchAddress] = useReducer(browserAddressBar, initialUrl, initialBrowserAddress);
  const addressRevision = useRef(0);
  const [draft, setDraft] = useState<{ text: string; revision: number }>();
  const { address, externalPage: addressPage } = browserAddressControls(addressBar, draft?.text, state);
  const [addressFocused, setAddressFocused] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [activeOrigin, setActiveOrigin] = useState<string>();
  const [historyOpen, setHistoryOpen] = useState(false);
  const historyAvailable = browserHistoryAvailable();
  const history = useBrowserHistory(root, historyAvailable && visible && (addressFocused || historyOpen));
  const suggestions = browserSuggestions(history.entries, address);
  const popup = state?.popup;
  const popupOpen = popup?.kind === 'open' ? popup : undefined;
  const popupSelected = popupOpen?.selected === true;
  const popupPage = popupOpen?.page;
  const suggestionsOpen = visible && !popupSelected && addressFocused && suggesting && !historyOpen && suggestions.length > 0;
  const selectedTab = popupSelected ? 'popup' : 'source';
  const sourceHost = browserUrl(state?.url)?.hostname;
  const popupAvailable = typeof window.workspace.browserPopupCommand === 'function';
  const [mountedScope, setMountedScope] = useState<BrowserScope>();
  const mountingRequest = useRef(requested);
  const requestResult = useEffectEvent((mounted: boolean) => onRequestResult?.(mounted));
  const ready = mountedScope === scope;
  const popupRecovery = popup?.kind === 'idle' ? popup.notice : undefined;
  const layoutToken = state?.popupLayout?.token;
  const externalAvailable = typeof window.workspace.openBrowserExternally === 'function';
  const popupChrome = useRef<HTMLDivElement>(null);
  const lastLayoutSequence = useRef(0);
  const renderedLayout = useRef<string>(undefined);
  const retryPlacement = useRef(0);
  const [failedLayout, setFailedLayout] = useState<string>();
  const needsPlacementRetry = Boolean(visible && !popupSelected && layoutToken && failedLayout === layoutToken);
  const externalPage = visible && !suggestionsOpen && !historyOpen && !popupSelected ? addressPage : undefined;
  const activeOption = suggestionsOpen ? suggestions.findIndex(entry => entry.origin === activeOrigin) : -1;
  const listId = useId();
  const sharePickerKey = useId();
  const optionId = (index: number) => `${listId}-${index}`;
  const pendingUrl = useRef(initialUrl);
  const reportNavigation = useEffectEvent(onNavigate);
  const reportTabInfo = useEffectEvent(onTabInfo);
  const [error, setError] = useState<string>();
  const [sharing, setSharing] = useState(false);
  const sharePage = state?.sharePage;
  const canShare = Boolean(visible && sharePage && !popupSelected && piTerminals.length && !sharing);
  const shared = state?.shared || Boolean(state?.sharedAttachment);
  const sharingWith = piTerminals.find(({ attachment }) => attachment === state?.sharedAttachment);
  const linkChoice = state?.linkChoice;
  const linkChoices = visible && linkChoice ? piTerminals.filter(({ attachment }) => linkChoice.attachments.includes(attachment)) : [];
  const sharingDescription = `${sharingWith ? `Shared with ${sharingWith.label}` : 'Shared with Pi'} · access continues in the background. Stop sharing revokes only this card.`;
  const addressField = useRef<HTMLInputElement>(null);
  const section = useRef<HTMLElement>(null);
  const canFind = Boolean(state?.url && !state.loading);
  const find = useBrowserFind({ scope, section, visible: visible && !popupSelected, ready: canFind, suggestionsId: listId, closeSuggestions });

  useLayoutEffect(() => {
    let active = true;
    let mounting = false;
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
        // The popup has its own display-only address; persist only the source.
        if (next.url) reportNavigation(next.url);
      }
      if (next.addressRevision !== addressRevision.current) {
        addressRevision.current = next.addressRevision;
        dispatchAddress({ kind: 'commit', url: next.url });
        if (document.activeElement !== addressField.current) discardStaleDraft();
      }
    });
    // A portal is attached by its parent layout effect; StrictMode can also
    // rehearse this effect. Neither the detached portal nor a rehearsal
    // unmount should participate in a pending Pi placement handshake.
    queueMicrotask(() => {
      if (!active) return;
      mounting = true;
      const openRequest = mountingRequest.current;
      void window.workspace.browserCommand(scope, { action: 'mount', ...(popupAvailable && { popupPresentation: true }),
        ...(openRequest && { openRequest: true }) }).then(() => {
        if (!active) return;
        mountingRequest.current = false;
        setMountedScope(scope);
        if (openRequest) requestResult(true);
      }, (error: unknown) => {
        if (!active) return;
        if (openRequest) requestResult(false);
        else setError(displayError(error));
      });
    });
    return () => {
      active = false;
      unsubscribe();
      if (!mounting) return;
      reportTabInfo();
      void window.workspace.browserCommand(scope, { action: 'unmount' }).catch(() => {});
    };
  }, [scope, popupAvailable]);
  useLayoutEffect(() => {
    renderedLayout.current = layoutToken;
    return () => { renderedLayout.current = undefined; };
  }, [scope, layoutToken]);
  const surface = useNativeSurface(visible && ready, (bounds, coveringPopover) => {
    if (renderedLayout.current !== layoutToken) return; // Cleanup of a retired layout effect.
    const picker = coveringPopover?.querySelector('[data-browser-share-picker]');
    const sharePicker = !bounds && picker?.getAttribute('data-browser-share-picker') === sharePickerKey ? { sharePicker: true as const } : {};
    if (!layoutToken || !popupAvailable) {
      if (!layoutToken) void window.workspace.browserCommand(scope, { action: 'place', bounds, ...sharePicker }).catch(() => {});
      return;
    }
    const rect = popupSelected ? popupChrome.current?.getBoundingClientRect() : undefined;
    const chrome = rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null;
    // Atomic acknowledgement: this render's layout and committed document,
    // measured below the actual chrome, go to the host in the same IPC.
    const sequence = Math.max(lastLayoutSequence.current + 1, Math.floor(performance.now() * 1000));
    lastLayoutSequence.current = sequence;
    return window.workspace.browserPopupCommand?.(scope, {
      action: 'present', token: layoutToken, sequence, bounds, chrome, ...sharePicker,
      ...(!bounds && coveringPopover && { popover: true }), viewport: { width: window.innerWidth, height: window.innerHeight },
    });
  }, layoutToken, () => retryPlacement.current, failed => {
    if (renderedLayout.current === layoutToken) setFailedLayout(failed ? layoutToken : undefined);
  });
  useLayoutEffect(() => {
    if (visible && !popupSelected) return;
    setAddressFocused(false);
    discardStaleDraft();
    closeSuggestions();
    setHistoryOpen(false);
  }, [visible, popupSelected]);
  useLayoutEffect(() => {
    if (activeOption >= 0) document.getElementById(optionId(activeOption))?.scrollIntoView({ block: 'nearest' });
  }, [listId, activeOption]);

  useEffect(() => {
    if (!visible || !ready) return;
    let active = true;
    // Consume a one-shot link or restored address only when the native view exists.
    queueMicrotask(() => {
      if (!active) return;
      const intent = takeLink?.(id);
      const url = pendingUrl.current;
      pendingUrl.current = undefined;
      const command: BrowserCommand | undefined = intent ? { action: 'follow-link', ...intent } : url ? { action: 'restore', url } : undefined;
      if (command) void window.workspace.browserCommand(scope, command).catch((error: unknown) => {
        if (active) setError(displayError(error));
      });
    });
    return () => { active = false; };
  }, [scope, visible, ready, id, takeLink]);

  const run = useCallback(async (command: BrowserCommand, isCurrent?: () => boolean) => {
    setError(undefined);
    try { await window.workspace.browserCommand(scope, command); return true; }
    catch (error) {
      if (!isCurrent || isCurrent()) setError(displayError(error));
      return false;
    }
  }, [scope]);
  const addressNavigation = useMemo(() => createBrowserAddressNavigation(dispatchAddress, run), [run]);

  async function openExternally(page: string) {
    setError(undefined);
    try { await window.workspace.openBrowserExternally?.(scope, page); }
    catch (error) { setError(displayError(error)); }
  }

  async function runPopup(command: BrowserPopupCommand) {
    setError(undefined);
    try { await window.workspace.browserPopupCommand?.(scope, command); }
    catch (error) { setError(displayError(error)); }
  }

  function discardStaleDraft() {
    const revision = addressRevision.current;
    setDraft(current => current?.revision === revision ? current : undefined);
  }

  function closeSuggestions() {
    setSuggesting(false);
    setActiveOrigin(undefined);
  }

  function navigate(url: string) {
    closeSuggestions();
    addressField.current?.blur();
    setDraft(undefined);
    void addressNavigation.navigate(url);
  }

  function share(attachment: string, token: string, fromLink = false) {
    if (!canShare) return;
    setSharing(true);
    void run({ action: fromLink ? 'choose-link-pi' : 'share', attachment, token }).finally(() => setSharing(false));
  }

  const stopSharing = <ModuleReference moduleId={sharingWith?.moduleId}>
    {(events) => <Button {...events} type="button" variant="compact-outline" size="status" className={toolbarButton} title={sharingDescription} aria-description={sharingDescription}
      onClick={event => { if (event.isTrusted) void run({ action: 'stop' }); }}>Stop sharing</Button>}
  </ModuleReference>;
  const message = error ?? state?.error;
  return <Tabs asChild unstyled value={selectedTab} onValueChange={tab => {
    if (popupOpen && (tab === 'source' || tab === 'popup')) void runPopup({ action: 'select', token: popupOpen.token, tab });
  }}>
  <section ref={section} aria-label="Workspace Browser" className="flex min-h-0 min-w-0 flex-1 flex-col">
    {popupOpen && <div ref={popupChrome} className="flex shrink-0 flex-col gap-1 overflow-hidden border-b border-border bg-muted/50 px-2 py-1"
      style={popupSelected ? { height: browserPopupBarHeight } : undefined}>
      <div className="flex min-w-0 items-center justify-between gap-1">
        <TabsList unstyled aria-label="Browser tabs" className="flex min-w-0 items-center gap-1">
          <TabsTrigger unstyled value="source" className={browserTab} title={sourceHost || 'Source page'}>
            <Globe className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{sourceHost || 'Source page'}</span>
          </TabsTrigger>
          <div role="presentation" className="relative shrink-0">
            <TabsTrigger unstyled value="popup" className={`${browserTab} pr-8`}>
              <SquareArrowOutUpRight className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
              Popup
            </TabsTrigger>
            <Button type="button" size="icon-xs" variant="compact-ghost" className="absolute inset-y-0 right-1 my-auto size-5"
              aria-label="Close popup" title="Close popup" onClick={event => {
                if (event.isTrusted) void runPopup({ action: 'close', token: popupOpen.token });
              }}><X aria-hidden="true" /></Button>
          </div>
        </TabsList>
        {popupSelected && shared && <div className="shrink-0">{stopSharing}</div>}
      </div>
      {popupSelected && (popupPage ? <Input aria-label="Popup address" className="h-7 min-w-0 bg-background text-sm" readOnly dir="ltr"
        value={popupPage.url} title={popupPage.url} /> : <span role="status" className="text-xs text-muted-foreground">Waiting for the popup to load…</span>)}
    </div>}
    <TabsContent unstyled value={selectedTab} className="flex min-h-0 min-w-0 flex-1 flex-col outline-none">
    <form hidden={popupSelected} className={popupSelected ? 'hidden' : 'flex min-w-0 flex-wrap items-center gap-1.5 border-b border-border p-2'} onSubmit={(event) => {
      event.preventDefault();
      navigate(address);
    }}>
      <Button type="button" variant="compact-outline" size="status" className={toolbarButton} aria-label="Back" title="Back" disabled={!state?.canGoBack} onClick={() => { setDraft(undefined); void addressNavigation.replace('back'); }}>
        <ArrowLeft aria-hidden="true" />
      </Button>
      <Button type="button" variant="compact-outline" size="status" className={toolbarButton} aria-label="Forward" title="Forward" disabled={!state?.canGoForward} onClick={() => { setDraft(undefined); void addressNavigation.replace('forward'); }}>
        <ArrowRight aria-hidden="true" />
      </Button>
      <Popover open={suggestionsOpen} onOpenChange={open => { if (!open) closeSuggestions(); }}>
        <PopoverAnchor asChild>
          <div className="min-w-24 flex-1">
            <Input ref={addressField} role="combobox" aria-label="Browser address" aria-autocomplete="list"
              aria-expanded={suggestionsOpen} aria-controls={suggestionsOpen ? listId : undefined}
              aria-activedescendant={activeOption >= 0 ? optionId(activeOption) : undefined}
              className="h-[30px] w-full rounded border-border bg-background px-2 text-sm dark:bg-background"
              spellCheck={false} autoComplete="off" placeholder="http://localhost:3000" value={address} maxLength={2048}
              onFocus={() => { setAddressFocused(true); setSuggesting(true); }}
              onBlur={() => { setAddressFocused(false); discardStaleDraft(); closeSuggestions(); }}
              onChange={event => {
                const text = event.target.value;
                const revision = addressRevision.current;
                setDraft(current => ({ text, revision: current?.revision ?? revision }));
                dispatchAddress({ kind: 'edit' });
                setActiveOrigin(undefined);
                setSuggesting(true);
              }}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing) return;
                if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && suggestions.length) {
                  event.preventDefault();
                  const down = event.key === 'ArrowDown';
                  const next = activeOption < 0 ? (down ? 0 : suggestions.length - 1)
                    : (activeOption + (down ? 1 : -1) + suggestions.length) % suggestions.length;
                  setSuggesting(true);
                  setActiveOrigin(suggestions[next].origin);
                } else if (event.key === 'Escape' && suggesting) {
                  if (suggestionsOpen) { event.preventDefault(); event.stopPropagation(); }
                  closeSuggestions();
                } else if (event.key === 'Enter' && activeOption >= 0) {
                  event.preventDefault();
                  navigate(suggestions[activeOption].origin);
                }
              }} />
          </div>
        </PopoverAnchor>
        <PopoverContent unstyled id={listId} role="listbox" aria-label="Browser history suggestions" align="start" collisionPadding={8}
          className="z-50 max-h-[var(--radix-popover-content-available-height)] w-[var(--radix-popover-trigger-width)] max-w-[var(--radix-popover-content-available-width)] overflow-auto rounded-md bg-popover p-1 text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10"
          onOpenAutoFocus={event => event.preventDefault()} onCloseAutoFocus={event => event.preventDefault()}
          onEscapeKeyDown={event => event.preventDefault()}
          onPointerDownOutside={event => { if (event.target === addressField.current) event.preventDefault(); }}>
          {suggestions.map(({ origin }, index) => <div key={origin} id={optionId(index)} role="option" aria-selected={index === activeOption}
            className="cursor-pointer break-all rounded px-2 py-1 hover:bg-accent aria-selected:bg-accent"
            onPointerDown={event => event.preventDefault()} onClick={() => navigate(origin)}>{origin}</div>)}
        </PopoverContent>
      </Popover>
      <Button type="submit" variant="compact-outline" size="status" className={toolbarButton} aria-label="Go" title="Go" disabled={!address.trim()}
        onMouseDown={event => {
          // A pointer submission can still use an active draft after the page changed.
          if (event.button === 0 && addressFocused && draft && draft.revision !== addressRevision.current) event.preventDefault();
        }}>
        <ArrowRight aria-hidden="true" />
      </Button>
      <Button type="button" variant="compact-outline" size="status" className={toolbarButton}
        aria-label={state?.loading ? 'Stop loading' : 'Reload'} title={state?.loading ? 'Stop loading' : 'Reload'}
        disabled={!state?.loading && !address.trim()} onClick={() => {
          if (state?.loading) void addressNavigation.cancel();
          else if (state?.url && addressBar.entry?.kind !== 'retry') void addressNavigation.replace('reload');
          else navigate(address);
        }}>
        {state?.loading ? <X aria-hidden="true" /> : <RotateCw aria-hidden="true" />}
      </Button>
      {find.available && <Button ref={find.trigger} type="button" variant="compact-outline" size="status" className={toolbarButton}
        aria-label="Find on page" title={`Find on page (${findShortcut})`} aria-keyshortcuts={findAriaShortcut}
        aria-expanded={find.open} aria-controls={find.open ? find.id : undefined} disabled={!canFind} onClick={() => find.openFromToolbar()}>
        <Search aria-hidden="true" />
      </Button>}
      {historyAvailable && <BrowserHistoryPicker root={root} open={visible && historyOpen} onOpenChange={setHistoryOpen} snapshot={history} onNavigate={navigate} buttonClass={toolbarButton} />}
      {/* Replace the control when its page changes, discarding any in-progress activation. */}
      {externalAvailable && <Button key={externalPage} type="button" variant="compact-outline" size="status" className={toolbarButton}
        aria-label={openExternallyLabel} title={openExternallyLabel} disabled={!externalPage}
        onClick={event => { if (event.isTrusted && externalPage) void openExternally(externalPage); }}>
        <ExternalLink aria-hidden="true" />
      </Button>}
      {shared ? stopSharing
        : linkChoice && linkChoices.length ? <BrowserSharePicker key={linkChoice.token} overlayKey={sharePickerKey}
          terminals={linkChoices} initiallyOpen disabled={!canShare} onShare={attachment => share(attachment, linkChoice.token, true)} />
        : piTerminals.length > 1 ? <BrowserSharePicker key={sharePage} overlayKey={sharePickerKey} terminals={piTerminals} disabled={!canShare}
          onShare={attachment => { if (sharePage) share(attachment, sharePage); }} />
        : <Button key={sharePage} type="button" variant="compact-outline" size="status" className={toolbarButton} disabled={!canShare}
          title={shareDescription} aria-description={shareDescription} onClick={event => { if (event.isTrusted && sharePage && piTerminals[0]) share(piTerminals[0].attachment, sharePage); }}>Share with Pi</Button>}
    </form>
    {popupAvailable && layoutToken && !popupSelected && <div className="grid shrink-0 border-b border-border px-2 py-1 text-xs">
      {/* Keep the retry reachable without moving a native source whose placement reply was lost. */}
      <span role={popupRecovery ? 'status' : undefined}
        className={`col-start-1 row-start-1 self-center text-muted-foreground${needsPlacementRetry ? ' invisible' : ''}`}>
        {popupRecovery}
      </span>
      <div className={`col-start-1 row-start-1 flex flex-wrap items-center gap-x-2 gap-y-1${needsPlacementRetry ? '' : ' invisible'}`}>
        <Button type="button" size="status" variant="compact-outline" onClick={event => {
          if (!event.isTrusted) return;
          retryPlacement.current++;
          setFailedLayout(undefined);
        }}>Retry page display</Button>
        <span role="status">The Browser could not confirm the page was displayed.</span>
      </div>
    </div>}
    {find.bar}
    {message && <p role="alert" className="px-2 py-1 text-xs text-destructive">{message}</p>}
    <div ref={surface} className="min-h-0 min-w-0 flex-1 overflow-hidden" data-browser-surface>
      {!state?.url && !popupSelected && <div className="space-y-2 p-3 text-sm text-muted-foreground">
        <p>{state?.loading ? 'Loading…' : 'Enter a web address to preview a page here.'}</p>
      </div>}
    </div>
    </TabsContent>
  </section>
  </Tabs>;
}
