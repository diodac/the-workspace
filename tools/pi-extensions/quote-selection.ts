import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { Box, Editor, isKeyRelease, isKeyRepeat, matchesKey, Text, truncateToWidth, visibleWidth, type Component, type TUI, type TuiAltScreen } from "@earendil-works/pi-tui";
const widgetId = "workspace-quote-selection";
const demoType = "workspace-quote-selection-demo";
const actions = [
  { id: "paste", label: "Paste · Enter" },
  { id: "cancel", label: "Cancel · Esc" },
] as const;
const legacyEnterQuietMs = 1_000;
type Action = (typeof actions)[number]["id"];
type PendingQuote = { text: string; draft: string };

function observeSelectionCopy(view: TUI, beforeCopy: () => ((text: string) => void) | undefined) {
  // Pi has no public copy event. Both mouse and keyboard selection copies
  // call this internal method; scope the wrapper to the current terminal.
  type SelectionCopy = (this: TuiAltScreen, text: string) => Promise<boolean>;
  const prototype = Object.getPrototypeOf(view) as { copyTextToClipboard?: SelectionCopy } | null;
  const original = prototype?.copyTextToClipboard;
  if (!prototype || typeof original !== "function") return;
  let attached = true;
  const wrapped: SelectionCopy = async function (text) {
    const afterCopy = attached && this.terminal === view.terminal ? beforeCopy() : undefined;
    const copied = await original.call(this, text);
    if (copied && attached) afterCopy?.(text);
    return copied;
  };
  prototype.copyTextToClipboard = wrapped;
  return () => {
    attached = false;
    if (prototype.copyTextToClipboard === wrapped) prototype.copyTextToClipboard = original;
  };
}

function preview(text: string, width: number, theme: Theme): string[] {
  const lines = text.split("\n");
  return [
    theme.fg("accent", "Quote selection"),
    ...lines.slice(0, 3).map((line) => theme.fg("dim", `│ ${line.replaceAll("\t", "    ")}`)),
    ...(lines.length > 3 ? [theme.fg("dim", "│ …")] : []),
    "",
  ].map((line) => truncateToWidth(line, width));
}

export default function quoteSelection(pi: ExtensionAPI) {
  let tui: (TUI & Partial<TuiAltScreen>) | undefined;
  let stopObserving: (() => void) | undefined;
  let pending: PendingQuote | undefined;
  let escapeCaptured = false;
  let enterCaptured = false;
  let legacyEnterUntil = 0;
  let generation = 0;
  let copySequence = 0;

  function dismiss() {
    copySequence++;
    pending = undefined;
    tui?.requestRender();
  }

  function currentQuote(ctx: ExtensionContext) {
    if (pending && ctx.ui.getEditorText() !== pending.draft) {
      copySequence++;
      pending = undefined;
    }
    return pending;
  }

  function act(ctx: ExtensionContext, action: Action) {
    const quote = currentQuote(ctx);
    if (!quote) return;
    if (action === "paste") {
      try {
        const editor = tui?.getFocusedComponent?.();
        const atLineStart = editor instanceof Editor ? editor.getCursor().col === 0 : quote.draft.length === 0;
        const body = JSON.stringify({
          source: `Pi session ${ctx.sessionManager.getSessionId()} (transcript selection)`,
          quote: quote.text,
        }, null, 2);
        ctx.ui.pasteToEditor(`${atLineStart ? "" : "\n"}[Text note]\n${body}\n`);
      } catch {
        ctx.ui.notify("Could not paste the selection into the draft.", "error");
        return;
      }
    }
    dismiss();
  }

  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    ctx.ui.setWidget(widgetId, (view, theme) => {
      tui = view as TUI & Partial<TuiAltScreen>;
      stopObserving?.();
      stopObserving = observeSelectionCopy(view, () => {
        const sequence = ++copySequence;
        const draft = ctx.ui.getEditorText();
        return (text) => {
          if (sequence !== copySequence || ctx.ui.getEditorText() !== draft) return;
          // Keep line breaks and tabs, but do not feed terminal controls to the editor.
          const quote = text.replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
          pending = quote.trim() && quote.length <= 50_000 ? { text: quote, draft } : undefined;
          view.requestRender();
        };
      });
      const labels = actions.map((action) => `[${action.label}]`);
      const layout = (width: number) => {
        const rows: string[] = [];
        const buttons: { id: Action; x: number; row: number; width: number }[] = [];
        let x = 0;
        labels.forEach((label, i) => {
          const text = truncateToWidth(label, width);
          const size = visibleWidth(text);
          if (x && x + size > width) x = 0;
          if (!x) rows.push("");
          const row = rows.length - 1;
          rows[row] += (x ? "  " : "") + theme.fg("accent", text);
          buttons.push({ id: actions[i].id, x, row, width: size });
          x += size + 2;
        });
        return { rows, buttons };
      };
      const content: Component = {
        render(width) {
          const quote = currentQuote(ctx);
          if (!quote) return [];
          return [...preview(quote.text, width, theme), ...layout(width).rows];
        },
        handleMouse(event) {
          const quote = currentQuote(ctx);
          if (!quote || event.type !== "click" || event.button !== "left") return;
          const row = event.y - preview(quote.text, event.width, theme).length;
          const button = layout(event.width).buttons.find((item) => item.row === row && event.x >= item.x && event.x < item.x + item.width);
          if (!button) return;
          // Let the renderer finish dispatching the click before changing the widget/dialog.
          queueMicrotask(() => act(ctx, button.id));
          return { handled: true };
        },
        invalidate() {},
      };
      const panel = new Box(1, 1, (line) => theme.bg("selectedBg", line));
      panel.addChild(content);
      return panel;
    });
    ctx.ui.onTerminalInput((input) => {
      if (matchesKey(input, "escape")) {
        // A held Escape must not interrupt Pi after its initial press closes the widget.
        if (isKeyRelease(input)) {
          const consumed = escapeCaptured;
          escapeCaptured = false;
          return consumed ? { consume: true } : undefined;
        }
        if (escapeCaptured && isKeyRepeat(input)) return { consume: true };
        escapeCaptured = Boolean(currentQuote(ctx));
        if (!escapeCaptured) return;
        act(ctx, "cancel");
        return { consume: true };
      }
      // Pi treats raw LF as a newline, even when the key parser calls it Enter.
      if (input === "\n" || !matchesKey(input, "enter")) return;
      if (isKeyRelease(input)) {
        const consumed = enterCaptured;
        enterCaptured = false;
        legacyEnterUntil = 0;
        return consumed ? { consume: true } : undefined;
      }
      if (enterCaptured && isKeyRepeat(input)) return { consume: true };
      const legacy = input === "\r" || input === "\x1bOM";
      const now = performance.now();
      if (legacy && now < legacyEnterUntil) {
        // Without event types, an autorepeat is indistinguishable from another press.
        legacyEnterUntil = now + legacyEnterQuietMs;
        return { consume: true };
      }
      enterCaptured = false;
      legacyEnterUntil = 0;
      const editor = tui?.getFocusedComponent?.();
      if (!(editor instanceof Editor) || editor.capturesViewportInput || tui?.hasOverlay() || !currentQuote(ctx)) return;
      enterCaptured = true;
      if (legacy) legacyEnterUntil = now + legacyEnterQuietMs;
      if (!isKeyRepeat(input)) act(ctx, "paste");
      return { consume: true };
    });
  });

  pi.on("session_shutdown", () => {
    generation++;
    copySequence++;
    stopObserving?.();
    stopObserving = undefined;
    pending = undefined;
    escapeCaptured = false;
    enterCaptured = false;
    legacyEnterUntil = 0;
    tui = undefined;
  });

  pi.registerShortcut("ctrl+shift+y", {
    description: "Copy selected transcript text and show the quote widget",
    handler: async (ctx) => {
      if (ctx.mode !== "tui") return;
      if (!stopObserving || typeof tui?.copyActiveSelectionToClipboard !== "function") {
        ctx.ui.notify("Quote selection needs a compatible Pi fullscreen renderer.", "warning");
        return;
      }
      const started = generation;
      try {
        if (!await tui.copyActiveSelectionToClipboard() && generation === started) {
          ctx.ui.notify("Select text in the transcript first, or check that copying succeeded.", "warning");
        }
      } catch {
        if (generation === started) ctx.ui.notify("Could not copy the selection.", "error");
      }
    },
  });

  pi.registerEntryRenderer(demoType, () => new Text("Quote demo — select a few words here.\nCopy the selection to open the widget; start typing to close it.", 0, 0));
  pi.registerCommand("quote-demo", {
    description: "Show sample text to select, without calling the model",
    handler: async () => { pi.appendEntry(demoType); },
  });
}
