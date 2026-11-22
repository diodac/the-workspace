import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { Plug, Power } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import { ZoneHeader, ZoneIconButton } from '../layout/zone-layout';
import { parsePiResponseLink } from '../../shared/desktop-api';
import type { TerminalProgram, TerminalSize } from '../../shared/desktop-api';
import { displayError } from './display-error';
import '@xterm/xterm/css/xterm.css';

export function TerminalView({ root, taskId, program, controls, piScrollSensitivity, onOpenResponse, focusWhenAttached, onFocusHandled }: {
  root: string; taskId: string; program: TerminalProgram; controls: ReactNode; piScrollSensitivity: number;
  onOpenResponse(href: string, markdown: string): void;
  focusWhenAttached: boolean;
  onFocusHandled(): void;
}) {
  const openResponse = useEffectEvent(onOpenResponse);
  const focusHandled = useEffectEvent(onFocusHandled);
  const getPiScrollSensitivity = useEffectEvent(() => piScrollSensitivity);
  const currentTerminal = useRef<Terminal | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const current = useRef<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [ending, setEnding] = useState(false);
  const [state, setState] = useState<{ kind: 'connecting' | 'attached' | 'closed'; message?: string }>({ kind: 'connecting' });

  useEffect(() => {
    const element = host.current!;
    const api = window.workspace;
    let active = true;
    let id: string | null = null;
    let previewRequest = 0;
    const terminal = new Terminal({
      cursorBlink: true, fontSize: 13, scrollback: 2_000, fontFamily: 'Menlo, Consolas, monospace',
      // Compensate for xterm damping small trackpad deltas in mouse-reporting mode.
      scrollSensitivity: program === 'pi' ? getPiScrollSensitivity() : 1,
      linkHandler: {
        allowNonHttpProtocols: true,
        activate(event, href) {
          if (program !== 'pi' || !id || !event.isTrusted || !parsePiResponseLink(href)) return;
          event.preventDefault();
          const attachment = id;
          const request = ++previewRequest;
          void api.previewPiResponse(attachment, href).then((markdown) => {
            if (active && id === attachment && request === previewRequest) {
              setState({ kind: 'attached' });
              openResponse(href, markdown);
            }
          }, (error: unknown) => {
            if (active && id === attachment && request === previewRequest) setState({ kind: 'attached', message: displayError(error) });
          });
        },
      },
    });
    currentTerminal.current = terminal;
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(element);
    terminal.textarea?.setAttribute('data-terminal-input', '');

    function applyTheme() {
      const choice = document.documentElement.dataset.theme;
      const dark = choice === 'dark' || (choice !== 'light' && scheme.matches);
      terminal.options.theme = dark
        ? { background: '#0a0a0a', foreground: '#fafafa', cursor: '#fafafa' }
        : { background: '#ffffff', foreground: '#0a0a0a', cursor: '#0a0a0a' };
    }
    const scheme = window.matchMedia('(prefers-color-scheme: dark)');
    applyTheme();
    scheme.addEventListener('change', applyTheme);
    const themeWatcher = new MutationObserver(applyTheme);
    themeWatcher.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    function measure(): TerminalSize | null {
      if (!element.clientWidth || !element.clientHeight) return null;
      const proposed = fit.proposeDimensions();
      if (!proposed || !Number.isFinite(proposed.cols) || !Number.isFinite(proposed.rows)) return null;
      const { cols, rows } = proposed;
      const size = { cols: Math.min(1000, Math.max(2, cols)), rows: Math.min(1000, Math.max(2, rows)) };
      if (terminal.cols !== size.cols || terminal.rows !== size.rows) terminal.resize(size.cols, size.rows);
      return size;
    }

    function stop(reason: string) {
      if (!active) return;
      setState({ kind: 'closed', message: reason });
      if (id) void api.detachTerminal(id).catch(() => {});
      id = null;
      current.current = null;
    }

    const input = terminal.onData((text) => {
      if (id) void api.writeTerminal(id, text).catch((error: unknown) => { if (active) setState({ kind: 'attached', message: displayError(error) }); });
    });
    let lastSize = measure() ?? { cols: 80, rows: 24 };
    const observer = new ResizeObserver(() => {
      const next = measure();
      if (!id || !next || (next.cols === lastSize.cols && next.rows === lastSize.rows)) return;
      lastSize = next;
      void api.resizeTerminal(id, next).catch(() => {});
    });
    observer.observe(element);

    async function attach() {
      try {
        const attachment = await api.attachTerminal(root, taskId, program, lastSize);
        if (!active) { await api.detachTerminal(attachment); return; }
        id = attachment;
        current.current = attachment;
        const next = measure();
        if (next && (next.cols !== lastSize.cols || next.rows !== lastSize.rows)) {
          lastSize = next;
          await api.resizeTerminal(attachment, next);
        }
        if (!active) return;
        setState({ kind: 'attached' });
        while (active) {
          const output = await api.readTerminal(attachment);
          if (!active) break;
          if ('closed' in output) { stop(output.closed); break; }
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
      if (id) void api.detachTerminal(id).catch(() => {});
      current.current = null;
      observer.disconnect();
      themeWatcher.disconnect();
      scheme.removeEventListener('change', applyTheme);
      input.dispose();
      currentTerminal.current = null;
      terminal.dispose();
    };
  }, [root, taskId, program, attempt]);

  useEffect(() => {
    // Change the active instance without disposing xterm or reconnecting the PTY.
    if (program === 'pi' && currentTerminal.current) currentTerminal.current.options.scrollSensitivity = piScrollSensitivity;
  }, [program, piScrollSensitivity]);

  useEffect(() => {
    if (!focusWhenAttached || state.kind !== 'attached') return;
    const frame = requestAnimationFrame(() => {
      currentTerminal.current?.textarea?.focus({ preventScroll: true });
      focusHandled();
    });
    return () => cancelAnimationFrame(frame);
  }, [focusWhenAttached, state.kind]);

  async function end() {
    const attachment = current.current;
    if (!attachment || !window.confirm('End this terminal session and stop its program?')) return;
    setEnding(true);
    try { await window.workspace.endTerminal(attachment); }
    catch (error) {
      if (current.current === attachment) setState({ kind: 'attached', message: displayError(error) });
    } finally { setEnding(false); }
  }

  return (
    <div className="flex h-full min-h-0 flex-col" aria-label="Terminal session">
      <ZoneHeader title={program === 'pi' ? 'Terminal' : 'Shell'} controls={controls} detail={<>
        <span role="status" aria-live="polite" className="shrink-0">{state.kind === 'connecting' ? 'Connecting…' : state.kind === 'attached' ? 'Attached' : 'Disconnected'}</span>
        <span className="min-w-0 truncate" title={state.message ?? taskId}>{state.message ?? taskId}</span>
      </>} actions={<>
        {state.kind === 'closed' && <ZoneIconButton label="Reconnect" onClick={() => { setState({ kind: 'connecting' }); setAttempt(attempt + 1); }}><Plug /></ZoneIconButton>}
        {state.kind === 'attached' && <ZoneIconButton label="End session" disabled={ending} onClick={() => void end()}><Power /></ZoneIconButton>}
      </>} />
      <div ref={host} className="min-h-0 flex-1 overflow-hidden p-1" />
    </div>
  );
}
