import { Button } from '@/ui/shadcn/button';
import { Input } from '@/ui/shadcn/input';
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/ui/shadcn/popover';
import { ArrowLeft, ArrowRight, ChevronDown, ExternalLink, RotateCw, Search, X } from 'lucide-react';
import { useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { browserPopupBarHeight, type BrowserCommand, type BrowserPopupCommand, type BrowserScope, type BrowserState } from '../../shared/browser';
import { ModuleReference } from '../layout/module-reference';
import { useNativeSurface } from '../ui/use-native-surface';
import { browserAddressBar, browserAddressControls, createBrowserAddressNavigation, initialBrowserAddress } from './browser-address-bar';
import { BrowserHistoryPicker, browserSuggestions, useBrowserHistory } from './browser-history';
import { findAriaShortcut, findShortcut, useBrowserFind } from './browser-find';
import { displayError } from './display-error';

export type BrowserPiChoice = { moduleId: string; attachment: string; label: string };
export type BrowserTabInfo = Pick<BrowserState, 'title' | 'loading'>;

const toolbarButton = 'h-[26px] rounded-md px-2.5 text-muted-foreground hover:text-accent-foreground';
const openExternallyLabel = 'Open in default browser';
const popupConsent = 'The page or one of its frames can open the next popup within 30 seconds, even without a click.';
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
  const [addressBar, dispatchAddress] = useReducer(browserAddressBar, initialUrl, initialBrowserAddress);
  const addressRevision = useRef(0);
  const [draft, setDraft] = useState<{ text: string; revision: number }>();
  const { address, externalPage: addressPage } = browserAddressControls(addressBar, draft?.text, state);
  const [addressFocused, setAddressFocused] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [activeOrigin, setActiveOrigin] = useState<string>();
  const [historyOpen, setHistoryOpen] = useState(false);
  const history = useBrowserHistory(root, visible && (addressFocused || historyOpen));
  const suggestions = browserSuggestions(history.entries, address);
  const suggestionsOpen = visible && addressFocused && suggesting && !historyOpen && suggestions.length > 0;
  const popup = state?.privatePopup;
  const popupOpen = popup?.kind === 'open' ? popup : undefined;
  const popupPage = popupOpen?.page;
  const popupAvailable = typeof window.workspace.browserPopupCommand === 'function';
  const popupRecovery = popup?.kind === 'idle' ? popup.notice : undefined;
  const layoutToken = state?.privateLayout?.token;
  const popupChrome = useRef<HTMLDivElement>(null);
  const lastLayoutSequence = useRef(0);
  const renderedLayout = useRef<string>(undefined);
  const retryPlacement = useRef(0);
  const [failedLayout, setFailedLayout] = useState<string>();
  const needsPlacementRetry = Boolean(visible && !popupOpen && layoutToken && failedLayout === layoutToken);
  const externalPage = visible && !suggestionsOpen && !historyOpen && !popupOpen ? addressPage : undefined;
  const activeOption = suggestionsOpen ? suggestions.findIndex(entry => entry.origin === activeOrigin) : -1;
  const listId = useId();
  const optionId = (index: number) => `${listId}-${index}`;
  const pendingUrl = useRef(initialUrl);
  const reportNavigation = useEffectEvent(onNavigate);
  const reportTabInfo = useEffectEvent(onTabInfo);
  const [error, setError] = useState<string>();
  const [sharing, setSharing] = useState(false);
  const canShare = Boolean(!popup && state?.url && !state.loading && piTerminals.length && !sharing);
  const sharingWith = piTerminals.find(({ attachment }) => attachment === state?.sharedAttachment);
  const sharingDescription = `${sharingWith ? `Shared with ${sharingWith.label}` : 'Shared with Pi'} · access continues in the background. Stop sharing revokes only this card.`;
  const addressField = useRef<HTMLInputElement>(null);
  const section = useRef<HTMLElement>(null);
  const canFind = Boolean(state?.url && !state.loading);
  const find = useBrowserFind({ scope, section, visible, ready: canFind, suggestionsId: listId, closeSuggestions });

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
        if (next.url && !next.privatePopup) reportNavigation(next.url);
      }
      if (next.addressRevision !== addressRevision.current) {
        addressRevision.current = next.addressRevision;
        dispatchAddress({ kind: 'commit', url: next.url });
        if (document.activeElement !== addressField.current) discardStaleDraft();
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
  useLayoutEffect(() => {
    renderedLayout.current = layoutToken;
    return () => { renderedLayout.current = undefined; };
  }, [scope, layoutToken]);
  const surface = useNativeSurface(visible, (bounds) => {
    if (renderedLayout.current !== layoutToken) return; // Cleanup of a retired layout effect.
    if (!layoutToken || !popupAvailable) {
      if (!popup) void window.workspace.browserCommand(scope, { action: 'place', bounds }).catch(() => {});
      return;
    }
    const rect = popupChrome.current?.getBoundingClientRect();
    const chrome = rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null;
    // Atomic acknowledgement: this render's layout and committed document,
    // measured below the actual chrome, go to the host in the same IPC.
    const sequence = Math.max(lastLayoutSequence.current + 1, Math.floor(performance.now() * 1000));
    lastLayoutSequence.current = sequence;
    return window.workspace.browserPopupCommand?.(scope, {
      action: 'present', token: layoutToken, sequence, bounds, chrome,
      viewport: { width: window.innerWidth, height: window.innerHeight },
    });
  }, layoutToken, () => retryPlacement.current, failed => {
    if (renderedLayout.current === layoutToken) setFailedLayout(failed ? layoutToken : undefined);
  });
  useLayoutEffect(() => {
    if (visible) return;
    setAddressFocused(false);
    discardStaleDraft();
    closeSuggestions();
    setHistoryOpen(false);
  }, [visible]);
  useLayoutEffect(() => {
    if (activeOption >= 0) document.getElementById(optionId(activeOption))?.scrollIntoView({ block: 'nearest' });
  }, [listId, activeOption]);

  useEffect(() => {
    if (!visible || !pendingUrl.current) return;
    const url = pendingUrl.current;
    let active = true;
    // StrictMode mounts, cleans up and remounts effects. Do not consume the
    // restored address or navigate the native view that cleanup is closing.
    queueMicrotask(() => {
      if (!active) return;
      pendingUrl.current = undefined;
      void window.workspace.browserCommand(scope, { action: 'restore', url }).catch((error: unknown) => {
        if (active) setError(displayError(error));
      });
    });
    return () => { active = false; };
  }, [scope, visible]);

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
    try { await window.workspace.openBrowserExternally(scope, page); }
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

  function share(attachment: string) {
    setSharing(true);
    void run({ action: 'share', attachment }).finally(() => setSharing(false));
  }

  const message = error ?? state?.error;
  return <section ref={section} aria-label="Workspace Browser" className="flex min-h-0 min-w-0 flex-1 flex-col">
    <form inert={Boolean(popupOpen)} className="flex min-w-0 flex-wrap items-center gap-1.5 border-b border-border p-2" onSubmit={(event) => {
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
      <Button ref={find.trigger} type="button" variant="compact-outline" size="status" className={toolbarButton}
        aria-label="Find on page" title={`Find on page (${findShortcut})`} aria-keyshortcuts={findAriaShortcut}
        aria-expanded={find.open} aria-controls={find.open ? find.id : undefined} disabled={!canFind} onClick={() => find.openFromToolbar()}>
        <Search aria-hidden="true" />
      </Button>
      <BrowserHistoryPicker root={root} open={visible && historyOpen} onOpenChange={setHistoryOpen} snapshot={history} onNavigate={navigate} buttonClass={toolbarButton} />
      {/* Replace the control when its page changes, discarding any in-progress activation. */}
      <Button key={externalPage} type="button" variant="compact-outline" size="status" className={toolbarButton}
        aria-label={openExternallyLabel} title={openExternallyLabel} disabled={!externalPage}
        onClick={event => { if (event.isTrusted && externalPage) void openExternally(externalPage); }}>
        <ExternalLink aria-hidden="true" />
      </Button>
      {popup ? <span className="px-1 text-xs text-muted-foreground">Private · not shareable with Pi</span> : state?.sharedAttachment
        ? <ModuleReference moduleId={sharingWith?.moduleId}>
          {(events) => <Button {...events} type="button" variant="compact-outline" size="status" className={toolbarButton} title={sharingDescription} aria-description={sharingDescription}
            onClick={() => void run({ action: 'stop' })}>Stop sharing</Button>}
        </ModuleReference>
        : piTerminals.length > 1 ? <BrowserSharePicker terminals={piTerminals} disabled={!canShare} onShare={share} />
        : <Button type="button" variant="compact-outline" size="status" className={toolbarButton} disabled={!canShare}
          title={shareDescription} aria-description={shareDescription} onClick={() => { if (piTerminals[0]) share(piTerminals[0].attachment); }}>Share with Pi</Button>}
    </form>
    {popupAvailable && popup && popup.kind !== 'open' && <div className="grid shrink-0 border-b border-border px-2 py-1 text-xs">
      {/* Both sets size the same trusted row. A lost reply can leave the native
          source visible, so swapping controls must not move its rectangle. */}
      <div className={`col-start-1 row-start-1 flex flex-wrap items-center gap-x-2 gap-y-1${needsPlacementRetry ? ' invisible' : ''}`}>
        {popup.kind === 'armed' ? <>
          <Button type="button" size="status" variant="compact-outline" onClick={event => {
            if (event.isTrusted) void runPopup({ action: 'disarm', token: popup.token });
          }}>Cancel popup permission</Button>
          <span role="status">Allowed once. {popupConsent}</span>
        </> : <>
          <Button key={popup.token} type="button" size="status" variant="compact-outline" disabled={!visible || !popup.token || !externalPage}
            title={popupConsent} aria-description={popupConsent}
            onClick={event => { if (event.isTrusted && popup.token) void runPopup({ action: 'arm', token: popup.token }); }}>Allow next popup</Button>
          <span>{popupConsent}</span>
          {popupRecovery && <span role="status">{popupRecovery}</span>}
        </>}
      </div>
      <div className={`col-start-1 row-start-1 flex flex-wrap items-center gap-x-2 gap-y-1${needsPlacementRetry ? '' : ' invisible'}`}>
        <Button type="button" size="status" variant="compact-outline" onClick={event => {
          if (!event.isTrusted) return;
          retryPlacement.current++;
          setFailedLayout(undefined);
        }}>Retry page display</Button>
        <span role="status">The Browser could not confirm the private page was displayed.</span>
      </div>
    </div>}
    {find.bar}
    {message && <p role="alert" className="px-2 py-1 text-xs text-destructive">{message}</p>}
    {popupOpen && <div ref={popupChrome} aria-label="Private popup" className="flex shrink-0 flex-col gap-1 overflow-hidden border-b border-border bg-background px-2 py-1"
        style={{ height: browserPopupBarHeight }}>
        <div className="flex items-center justify-between gap-1 text-xs font-medium">
          Private popup
          {popupAvailable && <Button type="button" size="status" variant="compact-outline" onClick={event => {
            if (event.isTrusted) void runPopup({ action: 'close', token: popupOpen.token });
          }}>Close popup</Button>}
        </div>
        {popupPage ? <Input aria-label="Private popup address" className="h-7 min-w-0 text-sm" readOnly dir="ltr"
          value={popupPage.url} title={popupPage.url} /> : <span role="status" className="text-xs text-muted-foreground">Waiting for a verified page…</span>}
      </div>}
    <div ref={surface} className="min-h-0 min-w-0 flex-1 overflow-hidden" data-browser-surface>
      {!state?.url && !popupOpen && <div className="space-y-2 p-3 text-sm text-muted-foreground">
        <p>{state?.loading ? 'Loading…' : 'Enter a web address to preview a page here.'}</p>
        {popupAvailable && state?.popupSetup && !initialUrl && <>
          <Button key={state.popupSetup} type="button" size="compact" variant="compact-outline" onClick={event => {
            if (event.isTrusted && state.popupSetup) void runPopup({ action: 'prepare', token: state.popupSetup });
          }}>Start private popup session</Button>
          <p>Use a separate, temporary sign-in session. This card won’t be shareable with Pi.</p>
        </>}
      </div>}
    </div>
  </section>;
}
