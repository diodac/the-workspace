# Developing The Workspace

See the [README](../README.md#set-up-on-macos) for prerequisites and first-time setup.

## Run locally

Use the Node wrapper from the repository root:

```sh
bash tools/run-with-node.sh npm ci
bash tools/run-with-node.sh npm run dev
```

`npm run dev` uses `tools/dev.mjs` to supervise Electron under Electron Vite. After you confirm `app_restart`, Electron quits normally and the launcher replaces it without stopping the Vite server or the running Pi/Shell sessions. An ordinary quit, crash, or stop of the dev command does not relaunch the app. Calling `electron-vite dev` directly does not provide this restart path. The launcher uses Electron Vite’s executable and entry overrides; rerun the dev restart test when upgrading Electron Vite.

## Build the macOS app

Run `bash tools/run-with-node.sh npm run package:mac` on a Mac. It builds `The Workspace.app` for the current architecture under `out/macos/The Workspace-darwin-<arch>/`. The bundle has a local ad-hoc signature, not a Developer ID signature or notarization.

Quit the `npm start` or dev instance before opening the bundle. Both use the same application profile so existing settings and terminal references stay in place. macOS may ask for permission to access the Keychain again after switching bundles.

To smoke-test the bundle with an isolated profile, set `WORKSPACE_TEST_MAC_APP` to the `.app` path and `WORKSPACE_TEST_HC_BIN` to an installed `hc`, then run `bash tools/run-with-node.sh node --test src/electron/packaged-mac.test.cjs`.

## Package the standalone installer

Run `bash tools/run-with-node.sh npm run workspace:pack`. Upload the resulting `out/workspace-installer/diodac-create-the-workspace-*.tgz` to a GitHub release. To try it before uploading, pass the local `.tgz` path to `npx --package` as shown in the [README](../README.md#create-a-workspace-without-cloning-the-app). The archive contains the installer and workspace template, not the desktop app.

## Tests

Use the Node wrapper from this checkout:

```sh
bash tools/run-with-node.sh npm test
bash tools/run-with-node.sh npm run test:workspace
bash tools/run-with-node.sh npm run test:electron
```

`test:electron` builds once and runs `src/electron/*.test.cjs` sequentially in separate Node processes. Node expands the quoted glob, not the shell. Fixtures use disposable workspaces and Electron profiles, hidden windows, and intercept any test notifications. The existing build and fixtures still need Bash, `cp`, Git, and an Electron-capable desktop session (on Linux, provide a display such as Xvfb). The glob works without POSIX shell expansion; this does not imply native Windows support for the fixtures.

From a **disposable checkout**, run `WORKSPACE_TEST_DEV_RESTART=1 bash tools/run-with-node.sh node --test src/electron/dev-restart.test.cjs` to exercise the real dev command and confirm that it reuses Vite after a canceled or approved restart. The fixture takes a temporary profile, replaces the confirmation dialog, and keeps both Electron windows hidden.

After a build, use `node --test src/electron/<suite>.test.cjs` through the wrapper for a single suite, or add `--test-name-pattern` to focus on one case. Set `WORKSPACE_TEST_HC_BIN` and `WORKSPACE_TEST_PI_BIN` to the installed executables for the opt-in isolated Herdr and offline Pi integrations. The Browser picker and live screen-tab fixtures only need `WORKSPACE_TEST_HC_BIN`; the live MCP Apps smoke test additionally needs `WORKSPACE_TEST_MCP_ADAPTER` set to a local adapter fork checkout with dependencies installed. The `Restart Pi from the` smoke tests can also take `WORKSPACE_TEST_UPDATED_PI_BIN` to verify a restart across two installed Pi releases without updating the real installation. Protected Jira credential coverage is macOS-only.

For the isolated multi-card, detached/background, Pi conversation-transition and loopback diagnostics Browser smoke tests, build a disposable copy of the checkout (not the running app's `out`), then run the opt-in Browser fixtures from that copy:

```sh
bash tools/run-with-node.sh npm run build
WORKSPACE_TEST_HC_BIN=/path/to/hc WORKSPACE_TEST_PI_BIN=/path/to/pi \
  bash tools/run-with-node.sh node --test --test-name-pattern='Workspace Browser (isolates multiple|works for a detached Pi|drains submitted work|reports bounded loopback diagnostics)' src/electron/smoke.test.cjs
```

For the user-facing Browser history smoke, use the same disposable build and run `bash tools/run-with-node.sh node --test src/electron/browser-history.test.cjs`. It uses two synthetic workspace roots, local HTTP fixtures and a disposable app profile, with no Herdr or Pi requirement. It checks storage isolation, native-surface handoff to suggestions, keyboard drafts, completed vs. stopped visits (including an in-page address rewrite), clearing even during the first visit, and restore across desktop launches.

`npm test` covers the Browser find controller with fakes for Electron and loading; no GUI is needed. The separate Electron find smoke is **skipped by default**, including in `test:electron`. Only opt in from a disposable build in an isolated graphical session (for example, inside a test VM with its own desktop), **not on an active user's desktop**:

```sh
env -u PWDEBUG -u npm_config_pwdebug -u npm_package_config_pwdebug \
  WORKSPACE_TEST_BROWSER_FIND_ISOLATED=1 \
  bash tools/run-with-node.sh node --test src/electron/browser-find.test.cjs
```

The fixture clears debugger settings even in the test runner before loading Playwright, restores a synthetic workspace without a native picker, and checks for an inactive, hidden app before driving the renderer. It does not open native menus. Hidden launch and these checks do not guarantee that Playwright's protocol attachment or synthetic renderer actions cannot affect system focus; graphical isolation is required. It uses two unshared local HTTP cards without Herdr or Pi. It exercises real Chromium matches, stale replies, highlight cleanup and address suggestions. Host keys are sent to the renderer; guest keys call the `WebContentsView`'s `before-input-event` listener with simulated focus. Neither path verifies delivery of a system keyboard shortcut or a native focus handoff. Find uses app-window-only Browser IPC, card scope and native placement; it is not a Pi Browser action.

`npm test` also covers **Open in default browser** with fake native views and a mocked `shell.openExternal`. It verifies the exact settled main-frame URL, stale page tokens, card/workspace/window scope, disallowed URLs, and sanitized shell errors. The same suite verifies cross-origin revocation and cancellation, redirect-away-and-back handling, the chooser's document and attachment binding, and the unshared native guest menu request. Recheck Electron's synchronous navigation throttles and `-ready-to-commit-navigation` backstop when upgrading Electron.

Run `bash tools/run-with-node.sh node_modules/.bin/tsx --test src/client/workspace/browser-links.test.ts` for modifier and recipient selection tests. In a disposable build, `bash tools/run-with-node.sh node --test src/electron/browser-links.test.cjs` exercises the Markdown chooser and the General xterm link with a hidden window and mock IPC. It does not activate the app or test a native guest context menu. The opt-in `Workspace Browser opens and shares beside a live General Pi` smoke covers the real General Pi channel.

To reproduce Pi Browser placement with React StrictMode effect replay, build in a **disposable copy**. Electron Vite's normal build bundles production React; explicitly rebuild just the renderer with Vite and development React:

```sh
bash tools/run-with-node.sh npm run build
NODE_ENV=development bash tools/run-with-node.sh node --input-type=module -e '
  import { resolve } from "node:path";
  import { build } from "vite";
  import config from "./electron.vite.config.mts";
  await build({ ...config.renderer, configFile: false, mode: "development", base: "./",
    build: { ...config.renderer.build, outDir: resolve("out/renderer"), emptyOutDir: true } });'
WORKSPACE_TEST_STRICT_BROWSER_PLACEMENT=1 bash tools/run-with-node.sh node --test src/electron/browser-placement.test.cjs
```

The fixture asserts that React actually replays effects, launches hidden with a temporary profile, and uses mock terminal and Browser IPC. It checks mounting before placement without attaching Pi or activating a task, cancellation of a delayed mount, refusal of unknown General IDs, and no remount on a real visit. It does not navigate a Browser guest or need Herdr or Pi.

#### Modified clicks inside Browser pages

The main Browser guest can use a dedicated sandboxed, context-isolated preload in Electron 45.4.1. It exposes no API to the page. Capture listeners installed at document start require Chromium-trusted mouse events and the same hit-tested HTTP(S) anchor and resolved address on down and click; download links are excluded. The host enables only the registered source WebContents, then checks main-frame IPC, a single matching native down/up pair, coordinates, focus, placement, and the same settled document. It never uses popup disposition or timing to infer the URL. Once the preload matches a shortcut press and click, it consumes the click even if the destination has changed: a swapped link cannot fall through to a native popup. The trusted Workspace screen selects the Pi candidates, and the new card uses the existing origin-checked sharing flow. Popup children and iframe links do not get this shortcut.

From a disposable build, run `bash tools/run-with-node.sh node --test src/electron/browser-guest-links.test.cjs`. This hidden fixture uses real Chromium mouse dispatch, with only host visibility/focus predicates simulated. It verifies a delayed blank popup that later loads a long sign-in URL, as well as the captured shortcut destination, spoofed DOM clicks, link swapping, and the absence of a page-facing API. It does not verify physical OS input or native focus handoff. Recheck the preload and input event order on Electron upgrades.

#### Playwright locators in shared cards

The main build extracts the pinned Playwright injected engine and includes its license files. The engine is initialized on demand in the same Electron isolated world as Browser automation. Workspace passes only validated locator chains and operations to the engine: there is no Playwright server, DevTools endpoint, script evaluator exposed to Pi, or separate browser profile. Main-frame, origin, modal, grant and conversation checks still apply; the host sends checked input directly to the shared WebContents. The build excludes password, file and hidden inputs from Playwright snapshot nodes and accessible-name calculations. Review that adaptation and rerun the `uses Playwright locators` Electron smoke test when upgrading Playwright.

#### Native Browser popups

Popup support is version-gated to Electron **45.4.1**. In the [tagged WebContents implementation](https://github.com/electron/electron/blob/v45.4.1/lib/browser/api/web-contents.ts) `setWindowOpenHandler` decides synchronously before creation; the public handler details do not include a verifiable per-request user gesture. The [native path](https://github.com/electron/electron/blob/v45.4.1/shell/browser/api/electron_api_web_contents.cc) creates the child in the source BrowserContext. The [`createWindow` callback](https://github.com/electron/electron/blob/v45.4.1/lib/browser/guest-window-manager.ts) receives that already-created `webContents` and must return the same object; `did-create-window` fires only on the alternative `BrowserWindow` path. We adopt only the supplied contents, not renderer-parsed window options, and neither read/forward the POST body nor issue a replacement load. In this version, `WebContentsView` adoption replaces the guest’s preferences for future renderer processes, so the same fixed preferences must be passed both before native creation and at adoption. Re-audit on Electron upgrades.

All cards (including Pi-initiated cards) use the existing persistent profile for the workspace. **Open Browser** starts an unshared card. Task and General layouts migrate the former manual UUIDs to fresh IDs with the same placement and active selection, without restoring a stored address or opening the old memory partition. There is no cookie migration. Source addresses and explicitly submitted visits use normal layout and history rules; a child never contributes to either. Clear browsing data closes the source and child before clearing the profile, revokes grants, and leaves saved source addresses in place without reloading them.

Chromium creates the child in its opener’s BrowserContext, preserving native opener rules and shared site state. The Browser initially selects the new popup tab. Switching back to the source tab hides the child without destroying it. Neither selection checks, suspends, or replaces the Pi grant, even when source work is outstanding. The Browser list, automatic context, DOM, pointer and screenshots remain tied to the source WebContents; screenshot capture uses `stayHidden`. The child’s address goes only to trusted popup chrome. **Stop sharing** remains available there and revokes source access without closing the child. New explicit grants still require the displayed source: toolbar and shortcut-picker tickets bind to the verified displayed document, not only its origin or URL. The card’s Pi chooser may cover that same document without discarding its ticket; tab hides, other overlays and navigations do not carry it forward. A missing native adoption fences future popups and asks the user to reopen the card; it does not fence access to a verified source. Site-controlled cookies, storage and opener communication are not isolated by a card grant.

A renderer without popup placement IPC uses ordinary placement and can share, but gets no popups. Pi’s first open uses a one-shot, scoped mount request and the existing origin approval. A user navigation or card closure cancels a pending initial approval; no positive native placement is needed. Ctrl/Cmd-click opens a separate card with its own destination and recipient checks. Popup children cannot use that shortcut; their context menu can open a detached, unshared card in the same profile.

A settled source document can request a popup while its view is focused and placed in the foreground. The host does not infer a gesture from input timing, so a page can open a popup asynchronously. A card has room for one child at a time, and that child cannot open further windows. Replacing the source document or navigating from its toolbar closes the popup; a site-driven history or fragment update does not close an adopted child. While the popup exists, the opener runs without background timer throttling so it can observe callbacks through the native `WindowProxy`.

The initial `about:blank` document, including an explicit blank target, is never presented. The site can navigate the native child later; only a verified HTTP(S) commit without embedded credentials can be displayed, after trusted chrome acknowledges the address. Popup navigation does not use the Pi/address-bar URL length limit. Frame navigations and redirects remain guarded, and permissions remain blocked. Browser downloads use Electron's native save dialog: the host allows attributed HTTP(S) downloads and web-page exports via `data:` or a same-origin `blob:`, but never sets their save path. Canvas downloads remain blocked. Profile isolation is not a sandbox for local Pi processes or a guarantee against sites correlating users on their own servers.

Popup-capable surfaces use a single host-bound acknowledgement for the current chrome/layout revision, measured rectangle and viewport. The host conceals the old surface before publishing a replacement revision, checks the live document and layout, and sets new bounds before revealing either the child or returning source. This does not focus a view. A new tab selection retires the previous layout token. An unacknowledged commit or re-presentation of the selected child expires after four seconds; URL churn cannot renew the deadline. The background child has no presentation deadline. The source remains hidden until its own current chrome/layout is acknowledged. An unconfirmed placement retries with fresh measurements, at most three sends for unchanged geometry; after exhaustion the user can choose **Retry page display** in the trusted toolbar, even if the native source is already visible and only the response was lost. Resize or host zoom retires older geometry before any native placement. Overlay detection is sampled by the host renderer, not a synchronous native signal. In contrast, an HTML drag suppresses placement until drop or `dragend`, across layout revisions. Cards without popup capability retain their existing placement IPC.

**Known limitations in Electron 45.4.1:**

- A committed navigation error other than `ERR_ABORTED` can emit a local warning with the **full attempted URL**, including path/query/fragment. The tagged [`DidFinishNavigation` error branch](https://github.com/electron/electron/blob/v45.4.1/shell/browser/api/electron_api_web_contents.cc#L2942-L2956) calls `util::EmitWarning` before `did-fail-load`. The warning does not carry a session or `WebContents` identifier and [can fall back to native logging](https://github.com/electron/electron/blob/v45.4.1/shell/common/node_util.cc). A JavaScript load listener, per-profile request handler, or Node warning hook is not a reliable narrow filter. No process-wide warning suppression or URL rewriting is used. The Browser does not guarantee that attempted URLs stay out of local logs.
- Browser source and popup `WebContents` decline TLS client-certificate selection when Electron attributes the request to that view. In the [tagged app callback](https://github.com/electron/electron/blob/v45.4.1/shell/browser/api/electron_api_app.cc#L763-L824), the native layer receives `BrowserContext` and process ID but the app event exposes only `WebContents` (possibly `null`), destination and certificates. Unattributed requests, potentially including workers, can fall back to selecting the first matching platform certificate. No public per-session selector or SSL config disables that path. Denying all unattributed requests would also change unrelated mTLS (e.g. utility requests); destination matching or timing would not reliably isolate it. Do not advertise anonymity or strict no-client-certificate behavior. Prefer a native session-aware policy; an app-wide unattributed deny with a separately approved migration, or retaining the feature disabled, are alternatives if strict fail-closed behavior is required. Validate any fix in an isolated profile/OS certificate store with a synthetic CA and client certificate and attributed vs. unattributed requests, not real system credentials.

`npm test` covers controller and view-manager behavior with fakes: explicit sharing and revocation, card and origin scoping, foreground popup admission, legacy-preload placement, pending Pi approvals and actions, migration and history, popup and source-grant coexistence during automation and teardown, ordered geometry and visibility, deadlines, and cleanup. It does **not** prove the native event order, POST/cookies, Chromium opener behavior, or native view stacking. A separate local-only smoke test is **skipped by default**. It launches a visible desktop application and uses Playwright, so run it only from a disposable build in an **isolated graphical session** (e.g. a test VM), never on an active desktop:

```sh
WORKSPACE_TEST_BROWSER_POPUP_ISOLATED=1 \
  bash tools/run-with-node.sh node --test src/electron/browser-popups-native.test.cjs
```

The native Linux smoke is a release gate. Run it in an isolated X11 session (e.g. Xvfb with Openbox and `xdotool`) from a disposable checkout, with no user-data mounts. The fixture uses OS input on the native view for a `WindowProxy` and round-trip `postMessage`, a plain `_blank` link, and `_blank` POST through a 307 redirect. It checks delayed blank-window sign-in, nested-window denial, one concurrent popup per card, the persistent workspace profile, no renderer bridge, empty migration of a former manual card, destruction on hide or Close, data clearing, and normal source restoration after restart. It checks that capturing the covered source yields source pixels without uncovering it. It holds, refuses and replays IPC to verify both surface transitions, resize, host zoom, placement retries and deadlines. It also loses only the replies to native placement, then checks that the recovery button remains reachable without changing native bounds. On macOS it uses a CoreGraphics helper that needs existing permission to post events; do not grant it or run the fixture on the active desktop. The fixture uses loopback only and does not test external providers or mTLS.

The fixtures remove inherited `WORKSPACE_DELEGATION_*`, `HC_SOCKET`, `HC_TERMINAL_ID`, `HC_TERMINAL_SOCKET` and `WORKSPACE_PI_PREVIEW_SOCKET` before starting the isolated core and desktop. They use an offline Pi provider and local pages only. The conversation-transition fixture holds a submitted DOM action and a wait probe at the Electron API boundary and checks that the next conversation's reply cannot overtake their cleanup. The diagnostics fixture drives the real Pi tool against local synthetic failures, including unshared cards, child frames, redirects and a non-loopback origin handled in-process without external network access. Diagnostics uses a short-lived, card-local debugger attachment. It holds the card busy through cleanup, but may abandon pending read-only protocol calls on cancellation or timeout and detach its own client. It does not change the drain rules for input or other Browser actions. Controlled-transport backend tests cover stalled setup/final verification, a replacement debugger attachment, and events delivered after their actual start time. Chromium can send protocol events with additional fields to the host while attached; the observer does not log or retain these fields, ask for bodies, or expose protocol events or commands to Pi.

Browser transport and grants are keyed to the live Pi launch: the validated Herdr core, terminal address and private channel, exact Task/General scope, workspace root, and window. Existing observed Pi launches can register without attaching a terminal view. Requests revalidate the launch with the provider; a detached view's attachment ID cannot authorize a new share. Detach leaves the listener and conversation tracker running. A renderer or workspace reset closes sockets and revokes grants but preserves the live launch’s tracker, outstanding action drain, retired conversation tokens, and explicit-card-ID requirement. Only the exact launch in the original window and active workspace can resume its listener. Confirmed terminal exit and window close discard the tracker. A handshake with a different Herdr core also retires the previous core’s active and paused channels; a transient disconnect does not. Host restart begins with no trackers. The in-memory limits are 128 launch identities and 4,096 retired tokens per identity; an unavailable provider denies access without evicting an unconfirmed live identity.

The first card can mount in an inactive screen. The renderer confirms an unexpired request with the host and routes it to the matching active task or existing General tab without selecting it. A background-only screen never attaches its saved terminal modules until visited. New hidden guests start at 1024×700; hiding a previously placed card keeps its viewport. Native popups still require a focused foreground source. Browser requests from tasks require a fresh trusted task lookup and the same canonical path, device and inode observed for the launch. Authoritative catalog changes revoke grants, sockets and pending approvals for missing, invalid, archived, relocated or replaced task directories, even if a directory is replaced at the same path or the screen is inactive. A newly eligible task can rediscover its live Pi without attaching it. If discovery fails, a later authoritative catalog refresh can retry without overlapping scans. Task directory pins and invalidations survive workspace switches and window closure for the life of the verified launch. The host retains at most 128 task launches; it denies new pins at capacity rather than evicting live identities. Rediscovery does not restore sharing. Toolbar shares, shortcut auto-shares and recipient choices revalidate the launch and then check the attachment, card and document ticket immediately before granting. A stale or expired choice never grants access. The chooser dismisses on expiry so ordinary sharing is available again.

The copied Pi Browser extension uses Pi’s `context` event to add one request-only custom message, without triggering a turn or persisting an entry. Its internal token-wrapped `context-list` request reuses the live launch socket and the same grant selection as `list`, without taking session ownership or bypassing the drain. The host and extension project only card IDs and origins (up to eight, with a 500 ms lookup deadline and a 16 KiB reply limit). Explicit `list` is unchanged. The extension retains up to eight unacknowledged ended tokens in Pi process memory across runtime replacement. It retries the exact `session-done` notices before probing context on a new request. At capacity, it will not open another tool epoch until a slot is acknowledged; it never evicts a potentially active host token. No old-host fallback invokes public `list`.

Pi 1.7 and 1.8 can warm an idle cache by replaying the previous provider transcript without running `context` again. After projecting the first grant block, the extension uses `cache_warming_decision` to veto built-in warming for that Pi process, including across reloads: the decision event has no request identity. No settings are changed. This does not control later third-party hook overrides or provider retention. The hidden offline Pi fixtures check the model input and session file without issuing Browser tools. The idle-warming fixture enables an eligible cache, observes a real control replay, then verifies that the eligible request containing grants is not replayed after revocation.

PNGs are opt-in via suite-specific variables (`rg 'process.env.WORKSPACE_TEST_.*SCREENSHOT' src/electron`). For example, set `WORKSPACE_TEST_GIT_LAYOUT_SCREENSHOTS=out/git-layout` for Git diff layouts or `WORKSPACE_TEST_BUTTON_SCREENSHOTS=out/button-pilot` for the Inbox button pilot. Both capture two themes at two widths.

## Local Cursor Canvas preview

The preview uses Cursor's installed Canvas runtime; it doesn't redistribute it or connect to Cursor's runtime server. `src/electron/canvas-source.ts` pins the `cursor/canvas` and `cursor/pages` assets by digest. It transpiles a bounded, single TSX file without resolving dependencies or loading a project configuration. The JavaScript compiler alias is separate from the newer TypeScript checker used by `npm run typecheck`.

`src/electron/canvas-views.ts` runs the artifact in a sandboxed, opaque document in a separate in-memory Electron session. There is no preload, Node integration, host messaging bridge, Browser/Pi sharing, or persisted URL. The protocol serves only the document and its three modules, scoped to the owning WebContents. CSP, request filtering and the `Connection-Allowlist` header restrict network access. The latter is also required for [Chromium P2P enforcement](https://github.com/chromium/chromium/blob/156.0.8078.100/content/browser/browser_interface_binders.cc); CSP alone is not a WebRTC boundary. The host blocks native file chooser requests with `Page.setInterceptFileChooserDialog`. Before loading the SDK or artifact, the trusted bootstrap blocks incoming drag and paste events and disables the document stream methods that could remove those listeners. If the debugger session detaches, the view is destroyed. No renderer-facing API accepts DevTools commands.

Re-audit the network and file guards on an Electron upgrade and revalidate the runtime assets on a Cursor upgrade. This feature fails closed outside the audited macOS build of Electron 45.4.1. Test it with synthetic artifacts, a scratch workspace/home/profile, and the installed matching Cursor runtime:

```sh
bash tools/run-with-node.sh npm run build
WORKSPACE_TEST_CURSOR_CANVAS=1 WORKSPACE_TEST_HC_BIN="$(command -v hc)" \
  bash tools/run-with-node.sh node --test --test-name-pattern='a terminal Canvas link' src/electron/smoke.test.cjs
```

## Code structure

- `src/client`: React renderer, task screens, and generic layout.
- `src/electron`: desktop host, preload, and IPC wiring.
- `src/backend`: Electron-independent backend and in-process message bus.
- `src/shared`: contract used by both sides.

The [shared Markdown preview](../src/client/ui/markdown-preview.tsx) renders briefings, files, and Pi responses. To add a renderer for a fenced block type, pass a `codeBlockRenderers` map keyed by language.

## Dates and times

The app displays timestamps as `YYYY-MM-DD HH:mm:ss` in the system time zone, using a 24-hour clock regardless of the interface language. Use [`formatLocalDateTime`](../src/shared/local-date-time.ts) for timestamps displayed by the app. This does not change saved timestamps or rewrite dates in files, terminal output, or agent responses.

## UI control selection

For new or changed desktop UI, use the project's shadcn/ui controls. Check `src/client/ui/shadcn/` first. If a suitable component is missing locally, import it from the `radix-nova` registry configured in `components.json` rather than rebuilding it from HTML and feature-specific CSS. If neither a registry control nor a composition of controls fits, explain the gap and agree on an exception before introducing a custom control. React Flow owns diagram gestures, not form controls.

When reviewing a UI change, check the component imports as well as behavior: a passing hover or keyboard test does not establish that the shared control was used. Keep the explicit native integration exceptions below.

## Compact desktop buttons

Use [`Button`](../src/client/ui/shadcn/button.tsx) (shadcn/ui Radix Nova) for actions, with an explicit native `type`. The Nova variants and sizes are still available. For dense desktop controls:

- `size="compact"`: 32 px tall with 12 px semibold text and 14 px icons; use for Inbox toolbar, form and card actions.
- `size="status"`: 24 px tall with 12 px regular text and 14 px icons; use in the status bar and its compact popovers.
- `variant="compact-outline"`: transparent with a neutral border, for secondary actions such as Cancel, Edit and Refresh now.
- `variant="compact-ghost"`: muted text with no visible border, for low-emphasis triggers such as status monitors.
- Inbox-only color variants: `inbox-primary` for the solid blue Add and Save, `inbox-open` for the softer blue Open action, and `inbox-done` for the neutral Done action with a green hover. These do not change the neutral Nova `default` or `secondary` variants.

Pair a popover trigger with `<PopoverTrigger asChild><Button … /></PopoverTrigger>` to keep its ref, keyboard behavior and ARIA on one native button. Let `size` define dimensions and `variant` define color and interactive states; use `className` for local toolbar geometry rather than changing shared variants.

Migration boundaries: keep native menus and native select behavior (`NativeSelect` for Git checkout, and Jira). The Git **Split / Stacked** switch is a controlled single-selection `ToggleGroup`; arrows move focus and Enter or Space selects, with no empty state. The sandboxed Git renderer is independent of the app's shadcn controls. Zone tabs and their drag and overflow behavior are not part of this pass.
