# The Workspace

Electron and React app for file-based The Workspace tasks. The first tab is a dashboard that opens task screens. New active task screens start Pi in the task directory through herdr-core. Split a zone and add a briefing to see both side by side.

From this checkout:

```sh
npm ci
npm run dev
```

Choose **Open Workspace** and select a trusted root folder. The app runs that folder’s `task.mjs` through its Node wrapper to read the catalog and briefings. Select a task card from the dashboard to open or activate its tab. Choose **+** at the right of a zone header to add **Pi**, **Shell**, **Briefing**, or **Files** as the selected tab in that zone. To view modules side by side instead, split the zone first. Each new Pi or Shell module starts its own process. A subagent module attaches to the existing child instead. On a terminal module, **×** (**End session**) stops the process and closes the module after you confirm. Right-click the terminal module tab and choose **Detach Session** to remove the module but leave its process running in Herdr. Closing the whole screen tab still detaches its terminal views without stopping them. If a terminal loses its connection, **Reconnect** can start a replacement for a regular Pi or Shell module, but never reruns a subagent.

Use **+** in the window title bar to create a named general tab without a task. It starts Pi in the workspace root, and you can add Shell or Files from the zone menu. There is no briefing, tag editor, or Jira toolbar. As on a task tab, each Pi module shows its own status and the general tab shows one icon per distinct status. On screen tabs, idle appears only when there is no other status to show. To change the name, right-click the tab and choose **Rename Tab…** from the native context menu. Closing a general tab removes it from the list without ending its terminal processes.

The app saves each screen’s layout in the local Electron profile: splits, sizes, modules, selected tabs within zones, and the maximized zone. It does not save open files, Pi response or image previews, or review notes. Reopening a task restores its saved layout and reconnects its terminal modules to their original processes if those are still running. On restart, the app restores the window bounds and its maximized or full-screen mode. It restores open tabs, general tab names, their order, and the last selected tab from `.the-workspace/app/open-tabs.json`. If the selected tab is no longer available, the app opens the dashboard. It reconnects terminals for the selected screen; other screens wait until you select them. The dashboard shows activity and pending questions for recovered task Pi sessions. Showing a task’s Pi or subagent terminal clears that turn’s completion indicator in the zone, task tab, and dashboard, even across restarts. Unselected modules and zones hidden by maximization keep their unread completions. The app does not take over sessions started outside it.

- The dashboard and open briefings refresh when active tasks or their briefings change on disk, including nested tasks. The app does not watch the archive or scan worktrees for changes.
- Use **Browse files** for a read-only preview. It starts in the task directory on a task tab, or at the workspace root on a general tab. Markdown opens rendered; **Source** and other text files open in Monaco. The selected file reloads when it changes on disk, except for files in the archive. The directory list still uses **Refresh files**. Symlinks, Git metadata, binary files, and files over 512 KiB are excluded from preview.
- In a Pi 1.6 terminal started by this build on macOS or Linux, click **Open in Workspace** beside an answer to open a read-only Markdown preview with tables and clickable web links. Copy selected text into a rich-text editor to keep its links, or use **Copy Markdown** to copy the original answer, including link destinations. This also works when you `/resume` a conversation that predates the preview extension. Pi extensions are installed in the app profile at stable paths so `/reload` keeps working after a rebuild. Existing Pi processes started without the extension must be relaunched; resuming does not require rewriting the conversation.
- When a screen has exactly two zones side by side, opening a Pi answer or terminal image from the left selects its preview tab in the right zone without shifting keyboard focus to it. Outside that layout, a new preview opens beside the source. If the preview is already open, the app selects it where it is.
- Set `app.piScrollSensitivity` in `.the-workspace/settings.json` to tune Pi scrolling (default `4`; accepts numbers between `0.25` and `20`). Edits apply to running terminals without reconnecting; shell scrolling is unchanged.
- The shared `src/client/ui/markdown-preview.tsx` renders briefings, Markdown files, and Pi responses. Set `app.markdownTextWidthCh` in `.the-workspace/settings.json` for the text column (default `80`, valid range `20`–`300`). Tables and Mermaid diagrams use the pane width and scroll horizontally on their own. Click a table header to sort its rendered rows without changing the Markdown. For new fenced block types, pass a `codeBlockRenderers` map keyed by language.
- Review is opt-in per view. Select text or click a Markdown block, or select a code range in Monaco. The selection menu offers **Comment on selection** and **Add selection to Pi draft**. The latter adds the quote at the end of the draft, focuses the existing Pi view if one is open, and leaves the cursor on a new line without submitting anything. Single quotes and review batches use Pi's `[Text note]` header and `{ source, quote }` JSON, with any comment as plain text below it. The review panel opens beside the preview and collects notes from different views of the same open task until the tab is closed. Notes keep their original quote when the source changes. **Add review to Pi draft** inserts the batch without submitting it. If several Pi modules are open, draft actions target the most recently focused one. With no Pi module open, draft actions can still target a single live Pi process for the task without reopening its view.
- When you open or switch to a task or general tab, the first visible Pi terminal gets keyboard focus. The app does not select hidden module tabs or change the layout.
- Use **Maximize zone** to fill the task area and **Restore layout** to bring back the other modules at their previous sizes. Hidden modules keep their state and terminal connections.
- Right-click any module tab and choose **Rename Tab…** to change its label without restarting the module. Choose **Use default name** in the same dialog to undo a rename. Names are saved with the screen layout; temporary previews are not restored.
- Drag a module by its tab into another zone. Drop it on an occupied zone to group the modules into tabs, or on an empty zone to move it there. The source zone stays in place, even if it becomes empty. Moving and switching tabs preserves their state.
- Drag split dividers to resize zones, and drag screen tabs in the window title bar to reorder them. The dashboard stays first. Zone actions stay on the right and appear when you hover over the header or focus a control. Pin a task from its dashboard card to keep it at the top in this workspace and profile.
- Dashboard tag styles come from `.the-workspace/settings.json`, using legacy `tagSettings` or the older `tagColors` key. Pi turn completions send a native notification with sound when allowed by the OS. Pending questions stay visible until answered in Pi.
- The bottom bar counts attached and detached Pi sessions observed in the current workspace, even when the performance monitor is hidden. Click **Pi sessions** to see detached sessions, their state, and resident memory (RSS) where available. Hidden but still connected terminal views count as attached.
- The bottom bar also shows repository synchronization and performance. The app fetches `origin` on workspace open and once an hour; it only fast-forwards clean reference checkouts in `repos/` that track the default branch. It never advances task worktrees.

### Dates and times

The app displays timestamps as `YYYY-MM-DD HH:mm:ss` in the system time zone, using a 24-hour clock regardless of the interface language. Use [`formatLocalDateTime`](src/shared/local-date-time.ts) for timestamps displayed by the app. This does not change saved timestamps or rewrite dates in files, terminal output, or agent responses.

### Sync Jira status tags

Jira Cloud sync is opt-in. While the app is running, it checks Jira when you open a workspace and every five minutes after a check finishes. It finds active tasks (including nested tasks) by their primary Jira `/browse/KEY` link, not by epic or initiative. The app replaces only `status:` tags with the current Jira status, such as `status:In Review`. It skips unlinked and archived tasks, and leaves tags unchanged when it cannot get a status. Open **Jira** next to **Repos** in the status bar to see checked issues, updated tasks, errors, the last successful sync, and the next check. Use **Refresh now** to run an extra check. It does not need Pi and never writes to Jira.

1. Create an [Atlassian API token](https://support.atlassian.com/atlassian-account/docs/manage-api-tokens-for-your-atlassian-account/) for an account that can browse the linked issues. Choose a token with the `read:jira-work` scope.
2. On macOS, choose **Settings…** from the application menu or press **⌘,**. Under **Integrations / Jira Cloud**, enter your site URL, account email and token. For a scoped token, the app looks up the Cloud ID from the site URL. If you created a token without scopes, select **Without scopes**. Only task links on the configured site are synced.
3. Choose **Save Jira settings** to start syncing without an app restart. Use **Disconnect Jira** to remove the saved credentials and stop future checks; existing task tags stay as they are.

The app stores encrypted credentials in its Electron profile. Electron keeps the encryption key in macOS Keychain; the form never reads the saved token back. Saving fails if Keychain protection is unavailable. The previous plaintext `jira-sync.json` is no longer read or imported. If you created one, revoke that token in Atlassian, delete the old file and enter a new token in Settings.

### Inline images in Pi

Pi can display tool-result images directly in the terminal, including in fullscreen mode. Make sure **Show images** is enabled in Pi’s `/settings`. If Pi was already running before the update, it may need a new process; use **End session**, open a new Pi terminal, and `/resume` the conversation.

Click an image to open **Image preview** beside the terminal. Use the zoom buttons or scroll over the preview to zoom, drag to pan, and choose **Fit image** to reset. Clicking another image reuses the same module. The preview stays open when you scroll away from the image in Pi, but is not restored after an app restart.

The terminal uses the [Kitty graphics overlay](src/client/vendor/webterm/README.md) from the legacy app. xterm and its fit addon are pinned to compatible versions because the overlay relies on xterm’s APC parser. The Electron smoke suite checks rendering, the preview controls, and reattachment to the same Pi process through Herdr. This does not change how images are pasted or how the Markdown preview renders them.

### MCP Apps in the Workspace

When a tool opens an MCP App, Workspace adds an **MCP Apps** module for that Pi terminal. In a two-column layout, a terminal on the left opens the module in the existing right zone without moving keyboard focus. Later calls add views to the same list, even when they call the same tool. Switch between views without resetting them, or close them individually. Closing the module closes all its views. Views belong to the live Pi process, not the saved layout or chat history.

MCP Apps run in the adapter's sandbox; a view that requests tool access asks for consent inside the module. Sign-in and OAuth are unchanged.

This feature uses the local fork `pi-mcp-adapter` on branch `workspace/mcp-apps`, based on upstream `v7.0.1`. Install its dependencies from that checkout:

```sh
cd /path/to/pi-mcp-adapter
npm ci
```

In the Pi agent directory's `settings.json` (normally `~/.pi/agent/settings.json`), replace the `npm:pi-mcp-adapter` package entry with `"/path/to/pi-mcp-adapter"` (use your absolute path). If you used the earlier patched copy, remove both its package entry and the disabled npm entry. Leave other `packages` entries untouched.

The fork only embeds views in Pi terminals that load Workspace's extension; other Pi terminals retain their usual viewer. Reload Pi (`/reload`) after launching the updated Workspace build. Leave `openUi` enabled for each server whose views you want to use. To revert, restore the npm package entry in place of the local path.

### Restart the app from Pi

In a built app started with `npm start`, ask Pi to restart The Workspace. If you changed the app, build it first with `npm run build`. The `app_restart` tool asks for confirmation after Pi finishes responding. It does not build, commit, or publish anything. If Pi was already open when you installed this update, run `/reload` in that terminal to load the tool.

Only Electron restarts. Pi and Shell keep running in Herdr. If a task or general tab was selected, the app returns to it and reconnects to its terminals. The tool is not available in `npm run dev`.

### Share a live Pi session

Right-click the module tab of a running Pi or subagent and choose **Copy Pi Session Reference**. Paste the reference into another agent conversation. It contains the Herdr terminal address (such as `t7`) and the core ID. For a one-off request to another Workspace Pi, paste the full reference and ask Pi to use `workspace_delegate` in `peer` mode. For a plain terminal message, check that `hc server status` points to the same core before using `hc send t7 "…"`.

Copying does not send anything. The reference points to the live terminal, not to a saved Pi conversation: it stops working when the terminal ends and does not distinguish conversations switched within that terminal.

### Delegate a task to Pi

In a task's Pi terminal, ask Pi to delegate a specific task, for example: “Delegate a read-only review of this diff to a separate Pi, then check its findings.” `workspace_delegate` uses `spawn` to start a subagent, `continue` to send another assignment to it, and `peer` to ask an independent Pi. The app loads the tool in its own Pi terminals, not in your global Pi setup. Spawning a subagent requires a task terminal.

To delegate in a different directory, ask Pi to use `spawn` with `cwd`, for example: “Delegate this review in `tasks/my-subtask`.” The path is absolute or relative to the lead Pi’s working directory and must point to an existing directory under the same workspace’s `tasks/`. If you omit `cwd`, the worker starts in the lead Pi’s directory. Its tab and reports stay with the lead task, and `continue` reuses the worker without changing its directory. If Pi was already running when support for `cwd` was installed, start a new Pi terminal to use it.

Herdr runs the child in a separate, interactive terminal in the same task directory. A new child opens as a background tab in its parent's zone. The parent's **Subagents** button lists its live children, and each child has a **Go to parent agent** button. These buttons focus the matching tab wherever it is open, or reopen it in the current zone and attach to the same process. They never rerun the assignment.

Use `continue` with the original subagent ID to give the same Pi another assignment without losing its conversation. Wait for the child's report before sending it more work. Different children can work in parallel.

Use `peer` with a copied reference to an independent Workspace Pi on the same local Herdr Core. No new process starts and neither session becomes a subagent. Pi reports a busy target, an unsent draft, or an unsupported session without sending the request. Once accepted, the request expires after five minutes without interrupting the target. Older task Pi processes can load the updated extension with `/reload` after the updated app has started; older general Pi processes that never loaded the extension need a new process.

Both modes return reports without Electron. An idle sender starts a turn on receipt; a busy sender queues the report by default, unless steering was requested. Reloading, switching conversations, or exiting either Pi closes its pending channels; requests are not resumed.

Install `hc` (herdr-core) and `pi` for terminal features. The app uses `hc connect` to attach, and does not bypass Pi's own project trust prompt. `WORKSPACE_HC_BIN` and `WORKSPACE_PI_BIN` can point to explicit executables.

- `src/client`: React renderer, task screens, and generic layout.
- `src/electron`: desktop host, preload, and IPC wiring.
- `src/backend`: Electron-independent backend and in-process message bus.
- `src/shared`: contract used by both sides.

Run `npm test` for backend tests and `npm run test:electron` for the production build and desktop smoke tests. The smoke tests use hidden windows and capture native notifications instead of showing or playing them. Set `WORKSPACE_TEST_HC_BIN` and `WORKSPACE_TEST_PI_BIN` to the installed executables to also run an isolated herdr-core and offline Pi integration test. Set `WORKSPACE_TEST_MCP_ADAPTER` to the local adapter fork's checkout with dependencies installed to include the MCP Apps smoke test. Run both commands through the same Node wrapper.
