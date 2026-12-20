import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { History, Plug, X } from 'lucide-react';
import { useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { ZoneIconButton, type ModuleCloseAction } from '../layout/zone-layout';
import { KittyGraphics } from '../vendor/webterm/kitty/overlay';
import type { ImageSource } from '../image-source';
import { parseCanvasLink } from '../../shared/canvas-preview';
import type { CanvasArtifact } from './canvas-preview';
import type { PiHistoryRef } from '../../shared/pi-history';
import type { SavedSubagent, TerminalColors, TerminalContext, TerminalSize, TerminalTarget } from '../../shared/desktop-api';
import { isTerminalLink, parseWorkspaceNavigationLink, type TerminalLink } from '../../shared/workspace-links';
import { WorkspaceLinkNavigation } from '../workspace-link-navigation';
import { displayError } from './display-error';
import { BrowserLinkNavigation } from '../browser-link-navigation';
import type { McpAppsSnapshot } from './mcp-apps';
import '@xterm/xterm/css/xterm.css';

const terminalInset = 5;
const terminalColors = {
  dark: { background: '#0a0a0a', foreground: '#fafafa', cursor: '#fafafa' },
  light: { background: '#ffffff', foreground: '#0a0a0a', cursor: '#0a0a0a' },
} satisfies Record<'dark' | 'light', TerminalColors>;

type SourceTarget = Extract<TerminalTarget, { kind: 'alert-source' | 'inbox-source' | 'navigation-source' }>;
export function TerminalView({ root, context, tabTitle, target, subagentAddress, resumeFrom, onSavedChildren, visible, actionsHost, setCloseAction, piScrollSensitivity, onLinkActivate, onOpenTerminalLink, onImageActivate, onCanvasActivate, onClose, onFocus, focusWhenAttached, onFocusHandled, onAttachmentChange, onMcpApps, onOpenHistory, onPiConversationChange, attachFromSource }: {
  root: string; context: TerminalContext; tabTitle?: string; target: Exclude<TerminalTarget, SourceTarget>; actionsHost: HTMLElement; piScrollSensitivity: number; visible: boolean;
  setCloseAction?(action?: ModuleCloseAction): void;
  onFocus?(): void;
  onLinkActivate?(link: { attachment: string; href: string; signal: AbortSignal }): Promise<void>;
  onOpenTerminalLink?(href: TerminalLink, attachment: string): void;
  onImageActivate(image: ImageSource): void;
  onCanvasActivate(artifact: CanvasArtifact): void;
  onClose(): void;
  focusWhenAttached?: object;
  onFocusHandled(): void;
  onAttachmentChange(attachment?: string, browserAvailable?: boolean): void;
  onMcpApps?(snapshot: McpAppsSnapshot): void;
  onOpenHistory(ref: PiHistoryRef): void;
  onPiConversationChange?(ref?: PiHistoryRef): void;
  attachFromSource?: SourceTarget;
  subagentAddress?: string;
  resumeFrom?: string;
  onSavedChildren?(attachment: string, children?: SavedSubagent[]): void;
}) {
  const { kind: contextKind, id: contextId } = context;
  const kind = target.kind;
  const key = kind === 'observe-child' ? target.href : kind === 'subagent' ? target.id : target.key;
  const source = kind === 'observe-child' ? target.source : undefined;
  const readOnly = kind === 'observe-child';
  const program = kind === 'terminal' ? target.program : readOnly ? 'observer' : 'pi';
  const openWorkspaceLink = useContext(WorkspaceLinkNavigation);
  const followBrowserLink = useContext(BrowserLinkNavigation);
  const linkActivated = useEffectEvent(async (link: { attachment: string; href: string; signal: AbortSignal }, event: MouseEvent) => {
    if (parseWorkspaceNavigationLink(link.href)) return openWorkspaceLink?.(link.href, link.signal);
    if (isTerminalLink(link.href)) {
      if (program === 'pi') onOpenTerminalLink?.(link.href, link.attachment);
      return;
    }
    const canvas = parseCanvasLink(link.href);
    if (canvas) return onCanvasActivate({ href: link.href, name: canvas.name });
    if (program === 'pi' && visible && host.current && followBrowserLink?.(event, host.current, link.href, link.attachment)) return;
    return onLinkActivate?.(link);
  });
  const imageActivated = useEffectEvent(onImageActivate);
  const focusHandled = useEffectEvent(onFocusHandled);
  const attachmentChanged = useEffectEvent(onAttachmentChange);
  const appsChanged = useEffectEvent((snapshot: McpAppsSnapshot) => onMcpApps?.(snapshot));
  const conversationChanged = useEffectEvent((ref?: PiHistoryRef) => onPiConversationChange?.(ref));
  const getPiScrollSensitivity = useEffectEvent(() => piScrollSensitivity);
  // Apply to a new attachment only; focusing a live view should not reconnect its stream.
  const savedChanged = useEffectEvent((attachment: string, children?: SavedSubagent[]) => onSavedChildren?.(attachment, children));
  const getTarget = useEffectEvent(() => {
    if (attachFromSource) return attachFromSource;
    if (target.kind !== 'subagent' || subagentAddress) return target;
    if (!visible || !resumeFrom) return;
    resumedFrom.current = resumeFrom;
    return { ...target, resumeFrom };
  });
  const currentTerminal = useRef<Terminal | null>(null);
  const focusSuperseded = useRef(false);
  const host = useRef<HTMLDivElement>(null);
  const current = useRef<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [ending, setEnding] = useState(false);
  const [historySessionId, setHistorySessionId] = useState<string | null>(null);
  const [state, setState] = useState<{ kind: 'connecting' | 'attached' | 'closed'; message?: string }>({ kind: 'connecting' });

  // A restored child keeps its tab ID but has a new Herdr address. Retry a
  // closed view once per address, never interrupting an attached stream.
  const attachedChild = useRef<string | undefined>(undefined);
  const resumedFrom = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (kind !== 'subagent' || state.kind === 'connecting' || ending) return;
    if (subagentAddress) {
      if (attachedChild.current === subagentAddress) return;
      attachedChild.current = subagentAddress;
    } else if (!visible || !resumeFrom || resumedFrom.current === resumeFrom || attachedChild.current) return;
    if (state.kind === 'closed') {
      setState({ kind: 'connecting' });
      setAttempt(value => value + 1);
    }
  }, [kind, subagentAddress, resumeFrom, visible, state.kind, ending]);

  useLayoutEffect(() => {
    const attachment = current.current;
    if (state.kind !== 'attached' || !attachment || program !== 'pi') return;
    void window.workspace.setTerminalVisibility(attachment, visible, tabTitle).catch(() => {});
    if (visible) return () => { void window.workspace.setTerminalVisibility(attachment, false, tabTitle).catch(() => {}); };
  }, [program, state.kind, visible, tabTitle]);

  useEffect(() => {
    const element = host.current!;
    const api = window.workspace;
    let active = true;
    let id: string | null = null;
    let linkRequest: AbortController | undefined;
    let appsTimer: ReturnType<typeof setTimeout> | undefined;
    let lastApps = '';
    let lastChildren = '[]';
    let lastSessionId: string | null | undefined;

    async function observePi(attachment: string) {
      const view = await api.getPiViewState(attachment).catch(() => undefined);
      if (!active || id !== attachment) return;
      if (view) {
        const { apps, historySessionId, sessionId } = view;
        const children = JSON.stringify(view.savedChildren ?? []);
        if (children !== lastChildren) { lastChildren = children; savedChanged(attachment, view.savedChildren); }
        const ids = apps.map(({ id }) => id).join(',');
        if (ids !== lastApps) { lastApps = ids; appsChanged({ attachment, apps }); }
        if (sessionId !== lastSessionId) {
          lastSessionId = sessionId;
          conversationChanged(sessionId ? { attachment, sessionId } : undefined);
        }
        setHistorySessionId(historySessionId);
      }
      appsTimer = setTimeout(() => void observePi(attachment), view ? 750 : 2500);
    }

    function stopObservingPi() {
      clearTimeout(appsTimer);
      if (id && lastChildren !== '[]') savedChanged(id);
      if (id && lastApps) appsChanged({ attachment: id, apps: [] });
      lastApps = '';
      lastSessionId = undefined;
      if (program === 'pi') conversationChanged();
      setHistorySessionId(null);
    }

    const scheme = window.matchMedia('(prefers-color-scheme: dark)');
    function readColors() {
      const choice = document.documentElement.dataset.theme;
      return terminalColors[choice === 'dark' || (choice !== 'light' && scheme.matches) ? 'dark' : 'light'];
    }
    let colors = readColors();
    const terminal = new Terminal({
      allowProposedApi: true, disableStdin: readOnly, cursorBlink: !readOnly, fontSize: 13, scrollback: 2_000, fontFamily: 'Menlo, Consolas, monospace',
      theme: colors,
      vtExtensions: { kittyKeyboard: true },
      scrollbar: { width: terminalInset },
      // Compensate for xterm damping small trackpad deltas in mouse-reporting mode.
      scrollSensitivity: program === 'pi' ? getPiScrollSensitivity() : 1,
      linkHandler: {
        allowNonHttpProtocols: true,
        activate(event, href) {
          if (readOnly || !id || !event.isTrusted) return;
          event.preventDefault();
          linkRequest?.abort();
          const { signal } = linkRequest = new AbortController();
          // xterm reports mouseup at document level, after link activation. Hiding
          // the terminal sooner changes the release coordinates into a drag in Pi.
          setTimeout(() => {
            if (signal.aborted || !id) return;
            void linkActivated({ attachment: id, href, signal }, event).then(() => {
              if (!signal.aborted) setState({ kind: 'attached' });
            }, (error: unknown) => {
              if (!signal.aborted) setState({ kind: 'attached', message: displayError(error) });
            });
          }, 0);
        },
      },
    });
    currentTerminal.current = terminal;
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    // Keep Cmd+V native: Kitty would encode it as input and cancel the paste.
    terminal.attachCustomKeyEventHandler((event) => !(event.metaKey && !event.ctrlKey && !event.altKey
      && !event.shiftKey && event.key.toLowerCase() === 'v'));
    terminal.open(element);
    if (!readOnly) terminal.textarea?.setAttribute('data-terminal-input', '');
    const screen = terminal.element?.querySelector<HTMLElement>('.xterm-screen');
    const graphics = !readOnly && screen && KittyGraphics.supported(terminal) ? new KittyGraphics(terminal, screen, {
      className: 'workspace-kitty-overlay', storageLimit: 32, storageBytes: 64 * 1024 * 1024, maxImagePixels: 4096 * 4096,
      imageInteraction: {
        label: 'Open image preview',
        onActivate: ({ width, height, png }) => imageActivated({ width, height, blob: png }),
      },
      respond: (data) => { if (id) void api.writeTerminal(id, data).catch(() => {}); },
    }) : undefined;

    function applyTheme() {
      const next = readColors();
      if (next === colors) return;
      colors = next;
      // Herdr answers the PTY's color queries and notifies Pi of the change.
      if (id && !readOnly) void api.updateTerminalColors(id, colors).catch(() => {});
      terminal.options.theme = colors;
    }
    scheme.addEventListener('change', applyTheme);
    const themeWatcher = new MutationObserver(applyTheme);
    themeWatcher.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    function measure(): TerminalSize | null {
      if (readOnly || !element.clientWidth || !element.clientHeight) return null;
      const proposed = fit.proposeDimensions();
      if (!proposed || !Number.isFinite(proposed.cols) || !Number.isFinite(proposed.rows)) return null;
      const { cols, rows } = proposed;
      const size = { cols: Math.min(1000, Math.max(2, cols)), rows: Math.min(1000, Math.max(2, rows)) };
      if (terminal.cols !== size.cols || terminal.rows !== size.rows) terminal.resize(size.cols, size.rows);
      return size;
    }

    function stop(reason: string) {
      if (!active) return;
      linkRequest?.abort();
      setState({ kind: 'closed', message: reason });
      stopObservingPi();
      if (id) void api.detachTerminal(id).catch(() => {});
      id = null;
      current.current = null;
      attachmentChanged();
    }

    const input = terminal.onData((text) => {
      const attachment = id;
      if (attachment && !readOnly) void api.writeTerminal(attachment, text).catch((error: unknown) => {
        if (active && id === attachment) setState({ kind: 'attached', message: displayError(error) });
      });
    });
    let lastSize = measure() ?? { cols: 80, rows: 24 };
    const observer = new ResizeObserver(() => {
      const next = measure();
      if (!id || !next || (next.cols === lastSize.cols && next.rows === lastSize.rows)) return;
      lastSize = next;
      void api.resizeTerminal(id, next).catch(() => {});
    });
    if (!readOnly) observer.observe(element);

    async function attach() {
      try {
        const destination = getTarget();
        if (!destination) { stop('Waiting for the original parent conversation.'); return; }
        const initialColors = colors;
        const { attachment, browserAvailable } = await api.attachTerminal(root, { kind: contextKind, id: contextId }, destination, lastSize, initialColors);
        if (!active) { await api.detachTerminal(attachment); return; }
        id = attachment;
        current.current = attachment;
        if (!readOnly && colors !== initialColors) void api.updateTerminalColors(attachment, colors).catch(() => {});
        const next = measure();
        if (next && (next.cols !== lastSize.cols || next.rows !== lastSize.rows)) {
          lastSize = next;
          await api.resizeTerminal(attachment, next);
        }
        if (!active) return;
        attachmentChanged(attachment, browserAvailable);
        setState({ kind: 'attached' });
        if (program === 'pi') void observePi(attachment);
        while (active) {
          const output = await api.readTerminal(attachment);
          if (!active) break;
          if ('closed' in output) { stop(output.closed); break; }
          if ('size' in output) { terminal.resize(output.size.cols, output.size.rows); continue; }
          // The next read grants credit only after xterm has consumed these bytes.
          await new Promise<void>((resolve) => terminal.write(output.bytes, resolve));
        }
      } catch (error) {
        stop(displayError(error));
      }
    }
    void attach();

    return () => {
      active = false;
      linkRequest?.abort();
      stopObservingPi();
      if (id) void api.detachTerminal(id).catch(() => {});
      current.current = null;
      attachmentChanged();
      observer.disconnect();
      themeWatcher.disconnect();
      scheme.removeEventListener('change', applyTheme);
      input.dispose();
      graphics?.dispose();
      currentTerminal.current = null;
      terminal.dispose();
    };
  }, [root, contextKind, contextId, program, kind, key, source, readOnly, attempt]);

  useEffect(() => {
    // Change the active instance without disposing xterm or reconnecting the PTY.
    if (program === 'pi' && currentTerminal.current) currentTerminal.current.options.scrollSensitivity = piScrollSensitivity;
  }, [program, piScrollSensitivity]);

  useLayoutEffect(() => {
    if (!focusWhenAttached) return;
    focusSuperseded.current = false;
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    // A late attachment must not interrupt a newer user action. Programmatic focus
    // changes (e.g. a module picker's restoration) do not supersede the request.
    const supersede = () => { focusSuperseded.current = true; };
    document.addEventListener('pointerdown', supersede, options);
    document.addEventListener('keydown', supersede, options);
    return () => controller.abort();
  }, [focusWhenAttached]);

  useLayoutEffect(() => {
    if (!focusWhenAttached || state.kind !== 'attached') return;
    const frame = requestAnimationFrame(() => {
      if (!focusSuperseded.current) currentTerminal.current?.textarea?.focus({ preventScroll: true });
      focusHandled();
    });
    return () => cancelAnimationFrame(frame);
  }, [focusWhenAttached, state.kind]);

  function openHistory() {
    const attachment = current.current;
    if (attachment && historySessionId) onOpenHistory({ attachment, sessionId: historySessionId });
  }

  async function closeTab(event: ReactMouseEvent<HTMLButtonElement>) {
    if (state.kind === 'closed') {
      onClose();
      return;
    }
    const attachment = current.current;
    if (state.kind !== 'attached' || !attachment) return;
    const skipConfirmation = event.metaKey && event.detail > 0;
    if (!skipConfirmation && !window.confirm('End this session and close its terminal tab?')) return;
    setEnding(true);
    try {
      if (program === 'pi') {
        const { apps } = await window.workspace.getPiViewState(attachment).catch(() => ({ apps: [] }));
        await Promise.all(apps.map(({ id }) => window.workspace.closePiMcpApp(attachment, id)));
      }
      await window.workspace.endTerminal(attachment);
      onClose();
    } catch (error) {
      setState((state) => ({ ...state, message: displayError(error) }));
    } finally { setEnding(false); }
  }

  const closeLabel = state.kind === 'connecting' ? 'Connecting…' : state.kind === 'closed' ? 'Close terminal tab' : 'End session';
  const closeTitle = state.kind === 'attached' && navigator.platform.startsWith('Mac') ? `${closeLabel} (⌘+click to skip confirmation)` : closeLabel;
  const closeDisabled = state.kind === 'connecting' || ending;
  const closeRequest = useRef(closeTab);
  useLayoutEffect(() => { closeRequest.current = closeTab; });
  useLayoutEffect(() => {
    if (readOnly || !setCloseAction) return;
    setCloseAction({ title: closeTitle, disabled: closeDisabled, run: (event) => void closeRequest.current(event) });
    return () => setCloseAction();
  }, [setCloseAction, readOnly, closeTitle, closeDisabled]);

  return (
    <div className="flex h-full min-h-0 flex-col" aria-label={readOnly ? 'Read-only terminal preview' : 'Terminal session'} onFocus={onFocus}>
      {createPortal(<>
        {state.kind === 'closed' && !ending && <ZoneIconButton label="Reconnect"
          onClick={() => { setState({ kind: 'connecting' }); setAttempt((value) => value + 1); }}><Plug /></ZoneIconButton>}
        {state.kind === 'attached' && historySessionId && <ZoneIconButton label="Open full conversation history"
          disabled={ending} onClick={openHistory}><History /></ZoneIconButton>}
        {!readOnly && <ZoneIconButton label={closeLabel} title={closeTitle} disabled={closeDisabled} onClick={(event) => void closeTab(event)}><X /></ZoneIconButton>}
      </>, actionsHost)}
      {readOnly && <p className="shrink-0 border-b border-border px-2 py-1 text-xs text-muted-foreground">
        Read-only{state.kind === 'connecting' ? ' · Connecting…' : ''}
      </p>}
      {state.message && <p role="status" className="shrink-0 truncate px-2 py-1 text-xs text-muted-foreground" title={state.message}>{state.message}</p>}
      {/* FitAddon measures the host's full box, so keep padding on its wrapper. */}
      <div className="terminal-frame flex min-h-0 flex-1 flex-col" style={{ '--terminal-inset': `${terminalInset}px` } as CSSProperties}>
        <div ref={host} className={`min-h-0 flex-1 ${readOnly ? 'overflow-auto' : 'overflow-hidden'}`} />
      </div>
    </div>
  );
}
