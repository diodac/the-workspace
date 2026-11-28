# The Workspace

Electron and React app for file-based The Workspace tasks. The dashboard is always the first tab and cannot be closed. It starts with a **Tasks** module, available only on the dashboard. You can split the dashboard into zones and move modules between them, just as on task and general tabs.

## Create a workspace without cloning the app

On macOS, install Git and [nvm](https://github.com/nvm-sh/nvm), then run `nvm install 24.22.0`. Run the installer directly from the `.tgz` asset of a published GitHub release:

```sh
npx --yes --package='<URL of the installer .tgz asset>' create-the-workspace "$HOME/My Workspace"
```

This downloads only the installer and task CLI dependencies, not the Electron app or its source code. The destination must be new or empty and its parent must already exist. You can use the generated workspace with the CLI alone or open it in the desktop app later.

To build the release asset from this checkout, run `bash tools/run-with-node.sh npm run workspace:pack`. Upload the resulting `out/workspace-installer/diodac-create-the-workspace-*.tgz` to a GitHub release and use its download URL above. For testing before upload, pass a local `.tgz` path to `npx --package` instead of the URL.

## Set up on macOS

Install Git, [nvm](https://github.com/nvm-sh/nvm), and [Herdr Core (`hc`)](https://github.com/herdrdev/herdr-core#install). The desktop app checks that `hc --version` works before it opens a window. If the check fails, the app shows installation instructions and lets you retry or quit. In this application checkout, run `nvm install` to install the Node version pinned in `.nvmrc`, then:

```sh
bash tools/run-with-node.sh npm ci
bash tools/run-with-node.sh npm run workspace:init -- "$HOME/My Workspace"
bash tools/run-with-node.sh npm run build
bash tools/run-with-node.sh npm start
```

Choose a new or empty directory outside this checkout, under an existing parent. The initializer adds `tasks/`, `repos/`, generic skills and instructions, and installs the task CLI's locked dependencies. It leaves non-empty folders untouched and does not copy accounts, settings, existing tasks, or repositories. You can run it before installing the desktop app dependencies. For app development use `bash tools/run-with-node.sh npm run dev` instead of build and start.

Choose **File → Open Workspace…** and select the new folder (or an existing trusted workspace). The app runs that folder’s `task.mjs` through its Node wrapper to read the catalog and briefings. See the generated `README.md` for creating your first task without the app. The standalone installer and task CLI work without Herdr Core or Pi. Pi must be installed separately to use Pi terminals in the app. Jira and MCP integrations are optional and use settings you supply locally.

## Work with tasks

Select a task card in **Tasks** to open or activate its tab. New active task tabs start Pi in the task directory through herdr-core. Choose **+** in a zone header to see the modules available on that screen. To view modules side by side instead, split the zone first. Each new Pi or Shell module starts its own process. A subagent module attaches to the existing child instead. On a terminal module, **×** (**End session**) stops the process and closes the module after you confirm. Right-click the terminal module tab and choose **Detach Session** to remove the module but leave its process running in Herdr. Closing the whole screen tab still detaches its terminal views without stopping them. If a terminal loses its connection, **Reconnect** can start a replacement for a regular Pi or Shell module, but never reruns a subagent.

Use **View → Theme** to follow the system appearance or switch to light or dark. **View → Show Performance** toggles the performance monitor in the status bar. Both preferences are saved in the local profile.

Use **+** at the right end of the tab bar to create a named general tab without a task. It starts Pi in the workspace root, and you can add Shell or Files from the zone menu. There is no briefing, tag editor, or Jira toolbar. As on a task tab, each Pi module shows its own status and the general tab shows one icon per distinct status. On screen tabs, idle appears only when there is no other status to show. To change the name, right-click the tab and choose **Rename Tab…** from the native context menu. Closing a general tab removes it from the list without ending its terminal processes.

The app saves each screen’s layout in the local Electron profile: splits, sizes, modules, selected tabs within zones, and the maximized zone. It restores open file, Pi response, and image previews, but does not save review notes. Reopening a task restores its saved layout and reconnects its terminal modules to their original processes if those are still running. On restart, the app restores the window bounds and its maximized or full-screen mode. It restores open tabs, general tab names, their order, and the last selected tab from `.the-workspace/app/open-tabs.json`. If the selected tab is no longer available, the app opens the dashboard. It reconnects terminals for the selected screen; other screens wait until you select them. The dashboard shows activity and pending questions for recovered task Pi sessions. Showing a task’s Pi or subagent terminal clears that turn’s completion indicator in the zone, task tab, and dashboard, even across restarts. Unselected modules and zones hidden by maximization keep their unread completions. The app does not take over sessions started outside it.

**Sleeping Pi sessions.** A task’s main Pi can exit normally after at least 15 minutes both idle and detached. A hidden tab with an attached terminal is not detached. Pi stays running if the app cannot verify the saved conversation and its current branch, or if there is a draft, pending work, an open prompt or MCP App, or a live child terminal. Shells, general tabs and subagents are not put to sleep. A sleeping module in the saved task layout resumes its exact conversation when the task reopens. If you removed the module with **Detach Session**, use **Resume Pi** in that task. The terminal redraws the conversation; it does not restore the old scroll position or terminal-only output. Existing Pi processes need the updated integration (use `/reload` after updating the app).

- The dashboard and open briefings refresh when active tasks or their briefings change on disk, including nested tasks. The app does not watch the archive or scan worktrees for changes.
- Choose **View Git changes** in an active task to inspect its checkouts and those of any active nested tasks, including `worktrees/<space>/<repo>` in each task. The checkout selector shows paths relative to the open task (for example, `tasks/<child>/<repo>`), so checkouts with the same name stay separate. Select a staged, unstaged, or untracked file to see its local patch; use **Refresh** after editing. The tree and formatted patch run in a sandboxed frame with local assets, no network access and no desktop bridge; **Text view** switches back to the plain list and raw patch. In either view, select patch text to comment in the task’s review notes or add just the quote to a Pi draft. The note identifies the checkout, path, staged or working-tree change, and old/new file lines (patch lines for headers). Selecting text never sends it to Pi. This view does not stage, discard, or commit anything.
- Use **Browse files** for a read-only preview. It starts in the task directory on a task tab, or at the workspace root on the dashboard and on general tabs. Markdown opens rendered; **Source** and other text files open in Monaco. The selected file reloads when it changes on disk, except for files in the archive. The directory list still uses **Refresh files**. Symlinks, Git metadata, binary files, and files over 512 KiB are excluded from preview.
- In a Pi 1.6 terminal started by this build on macOS or Linux, click **Open in Workspace** beside an answer to open a read-only Markdown preview with tables and clickable web links. Copy selected text into a rich-text editor to keep its links, or use **Copy Markdown** to copy the original answer, including link destinations. This also works when you `/resume` a conversation that predates the preview extension. Pi extensions are installed in the app profile at stable paths so `/reload` keeps working after a rebuild. Existing Pi processes started without the extension must be relaunched; resuming does not require rewriting the conversation.
- When a screen has exactly two zones side by side, opening a Pi answer or terminal image from the left selects its preview tab in the right zone without shifting keyboard focus to it. Outside that layout, a new preview opens beside the source. If the preview is already open, the app selects it where it is.
- Choose **Recent previews** at the right of an image, Pi response, or file preview toolbar to reopen any of those three types from one list. Each screen keeps up to 12 recent entries in the local profile. On the dashboard, the list contains only files. Images and Pi answers are saved as snapshots; files reopen from disk by path. Closing a preview tab does not remove it from the list.
- Set `app.piScrollSensitivity` in `.the-workspace/settings.json` to tune Pi scrolling (default `4`; accepts numbers between `0.25` and `20`). Edits apply to running terminals without reconnecting; shell scrolling is unchanged.
- The shared `src/client/ui/markdown-preview.tsx` renders briefings, Markdown files, and Pi responses. Set `app.markdownTextWidthCh` in `.the-workspace/settings.json` for the text column (default `80`, valid range `20`–`300`). Tables and Mermaid diagrams use the pane width and scroll horizontally on their own. Click a table header to sort its rendered rows without changing the Markdown. For new fenced block types, pass a `codeBlockRenderers` map keyed by language.
- Review is opt-in per view. Select text or click a Markdown block, or select a code range in Monaco. The selection menu offers **Comment on selection** and **Add selection to Pi draft**. The latter adds the quote at the end of the draft, focuses the existing Pi view if one is open, and leaves the cursor on a new line without submitting anything. Single quotes and review batches use Pi's `[Text note]` header and `{ source, quote }` JSON, with any comment as plain text below it. The review panel opens beside the preview and collects notes from different views of the same open task until the tab is closed. Notes keep their original quote when the source changes. **Add review to Pi draft** inserts the batch without submitting it. Both actions ask you to choose a Pi tab before writing to its draft. Each choice shows the tab title and a short identifier; hover or focus it to highlight that tab. There is no fallback to the last focused or a detached Pi.
- When you open or switch to a task or general tab, the first visible Pi terminal gets keyboard focus. The app does not select hidden module tabs or change the layout.
- The split buttons add a zone to the right or below. Hold **Ctrl** while clicking to add it to the left or above instead. A zone created this way stays open after you close its last module. Use **Close zone** in its empty header to remove it.
- Use **Maximize zone** to fill the screen’s layout area and **Restore layout** to bring back the other modules at their previous sizes. Hidden modules keep their state and terminal connections.
- Right-click any module tab and choose **Rename Tab…** to change its label without restarting the module. Choose **Use default name** in the same dialog to undo a rename. Names are saved with the screen layout. Live MCP Apps are not restored.
- Drag a module by its tab into another zone. Drop it on an occupied zone to group the modules into tabs, or on an empty zone to move it there. The source zone stays in place, even if it becomes empty. Moving and switching tabs preserves their state.
- When some tabs do not fit in a zone, **+N** shows how many are partly or fully out of view. Click it to see all tabs in that zone and switch directly to one.
- Drag split dividers to resize zones. Drag screen tabs in the row below the title bar to reorder them. The dashboard stays first. Zone actions stay on the right and appear when you hover over the header or focus a control. Pin a task from its dashboard card to keep it at the top in this workspace and profile.
- Dashboard tag styles come from `.the-workspace/settings.json`, using legacy `tagSettings` or the older `tagColors` key. Pi turn completions send a native notification with sound when allowed by the OS. Pending questions stay visible until answered in Pi.
- The bottom bar counts attached and detached Pi sessions observed in the current workspace, even when the performance monitor is hidden. Click **Pi sessions** to see detached sessions, their state, and resident memory (RSS) where available. Hidden but still connected terminal views count as attached.
- The bottom bar also shows repository synchronization and performance. The app fetches `origin` on workspace open and once an hour; it only fast-forwards clean reference checkouts in `repos/` that track the default branch. It never advances task worktrees.

### Inbox

Move the pointer to the left edge below the tab bar to peek at the workspace Inbox over the current tab. Click **Pin Inbox** on the left of the title bar to dock it beside the tab bar and the current view. Click again to return to edge reveal without shifting the tabs. Drag the panel’s right edge to resize it in either mode, or focus the divider and use the left and right arrows. The app remembers the width and whether the panel is pinned for each workspace. Inbox lives only in this sidebar and shows cases across the workspace, regardless of the active tab. The title-bar badge counts new cases that appeared while the Inbox was hidden. It clears after three consecutive seconds with the Inbox visible, or as soon as you click inside it. A brief peek leaves the badge unchanged.

- **Open in Pi** goes to the exact agent or subagent waiting for an answer. Opening the terminal does not clear the question. Answer it in Pi or mark the Inbox case done; Done does not answer the question.
- A main Pi agent’s completed turn adds or replaces one case per saved conversation. The card title uses up to eight full words from your message; the note shows the task title when there is one. The title links to the original Pi conversation, which resumes if it is not open. Opening the link does not clear the case. **Done** or sending another message removes it from the active list. A completed turn does not add a case if that conversation is visible in the focused Workspace window. Switching away afterward does not create a case retroactively. Inbox does not copy agent answers. Existing Pi terminals with Inbox enabled can pick up this behavior through `/reload`.
- **Add** saves a reminder or a link to follow up on. From a task tab, you can link the case to that task. Add or change its optional note in **Add** or **Edit**. The note appears below the title in smaller text and brightens when you hover over the card or focus an action. There’s no live sync with Slack or GitHub.
- Ask Pi to put a follow-up in Inbox, for example: “Add ‘Check the rollout’ to my Inbox with a note to compare with Tuesday’s baseline.” `workspace_inbox_add` takes a title, optional note, HTTP(S) link and deadline (ISO 8601 with a UTC offset). The app links the case to the calling session’s task, if it has one. This requires the app to be running with the session’s workspace open. Use `/reload` in an existing Pi that already has `workspace_notify` to load the updated extension.
- **Pin to Now** keeps a case above the active queue so new and urgent cases do not displace it. Set the limit in **Settings → Inbox → Now limit** (default: 1; 0 turns it off). If Now is full, the pin action is hidden on other cases until you unpin one or raise the limit. Lowering the limit keeps the earliest pins; the rest return to the queue. Snoozing, completing or moving a case to the end unpins it.
- New cases move to the front, as do active cases when they cross the one-hour, five-minute or overdue deadline threshold. The deadline tag explains the urgency. **Move to end** puts a case at the bottom until it crosses another threshold or returns from a snooze.
- **Snooze** hides a case until the chosen time. **Done** completes a case in Inbox without updating its source. Use **Undo**, **Wake now**, or **Reopen** to reverse a manual status change. In **Done**, **Delete** replaces the case with an **Undo** button for five seconds. If you don’t undo, the case is permanently removed from Inbox without changing its source.

Cases, decisions and Pi conversation metadata are kept in the local application profile, separately for each workspace. Pi stores the original conversation. The app restores Pi questions from the session provider and does not store their text.

### Agent alerts

Ask Pi to use `workspace_notify` during a long-running job, for example: “Watch the rollout. Send a `warning` if it stalls and a `critical` alert if errors rise enough to consider a rollback.” The tool takes `title`, `message`, optional `level` (default `info`), and an optional `key` for repeated reports about the same issue. It does not wait for a response. Use short summaries without secrets or raw logs.

- **`info`** adds an unread entry without a banner, sound, or system notification.
- **`warning`** also shows a banner in the active window, or a silent system notification in the background.
- **`critical`** also requests a longer sound. System delivery and the sound of background notifications depend on OS settings.

The bell opens a menu without moving the current view. The badge counts unread entries at every level. The bell uses the highest unread level: neutral for `info`, amber for `warning`, red for `critical`. With no unread alerts, it returns to its default outline. Amber and red banners stay visible until dismissed or opened.

A repeated key in the same terminal updates one entry. The report count includes the original report and later updates, including escalations. Raising the level makes the entry unread again and can notify again. Click an entry, **Go to source**, or the system notification to reveal the originating Pi terminal, reattaching it if necessary. If the terminal ended, Workspace opens its task when available and does not restart that Pi.

Start a new Pi terminal to get the tool after updating Workspace; `/reload` alone cannot add it to a process launched by an older build. The app must be running with the source workspace selected. Reading an alert does not remove it. The list keeps up to 100 entries for the active workspace; the oldest drops out when the list fills. Restarting the app or switching workspaces clears the list. Slack is not used.

### Internal links

Use `[Open task: example](workspace://task/example)` in a Pi answer or rendered Markdown. Use the task ID, including for nested tasks. A click opens or selects its tab in the current workspace without resetting its layout or sessions. If the task is not yet in the catalog, the app refreshes it before reporting that the task is missing.

**Open in Workspace** uses `workspace://pi/response/<sessionId>/<entryId>` and still opens the preview beside the originating Pi terminal. It is not a shareable link to a conversation. After updating the app, run `/reload` in existing Pi terminals to regenerate those links; the old scheme is no longer supported. The `workspace://` scheme is handled only inside the app, not registered with the OS.

### Dates and times

The app displays timestamps as `YYYY-MM-DD HH:mm:ss` in the system time zone, using a 24-hour clock regardless of the interface language. Use [`formatLocalDateTime`](src/shared/local-date-time.ts) for timestamps displayed by the app. This does not change saved timestamps or rewrite dates in files, terminal output, or agent responses.

### Sync Jira status tags

Jira Cloud sync is opt-in. While the app is running, it checks Jira when you open a workspace and every five minutes after a check finishes. It finds active tasks (including nested tasks) by their primary Jira `/browse/KEY` link, not by epic or initiative. The app replaces only `status:` tags with the current Jira status, such as `status:In Review`. It skips unlinked and archived tasks, and leaves tags unchanged when it cannot get a status. Open **Jira** next to **Repos** in the status bar to see checked issues, updated tasks, errors, the last successful sync, and the next check. Use **Refresh now** to run an extra check. It does not need Pi and never writes to Jira.

1. Create an [Atlassian API token](https://support.atlassian.com/atlassian-account/docs/manage-api-tokens-for-your-atlassian-account/) for an account that can browse the linked issues. Choose a token with the `read:jira-work` scope.
2. On macOS, choose **Settings…** from the application menu or press **⌘,**. Under **Integrations / Jira Cloud**, enter your site URL, account email and token. For a scoped token, the app looks up the Cloud ID from the site URL. If you created a token without scopes, select **Without scopes**. Only task links on the configured site are synced.
3. Choose **Save Jira settings** to start syncing without an app restart. Use **Disconnect Jira** to remove the saved credentials and stop future checks; existing task tags stay as they are.

The app stores encrypted credentials in its Electron profile. Electron keeps the encryption key in macOS Keychain; the form never reads the saved token back. Saving fails if Keychain protection is unavailable. The previous plaintext `jira-sync.json` is no longer read or imported. If you created one, revoke that token in Atlassian, delete the old file and enter a new token in Settings.

### Full conversation history in Pi

Right-click a Pi tab and choose **Open Conversation History** to open **Pi History** alongside the terminal, even before compaction. After Pi compacts the active conversation branch, a history icon next to the tab’s close button opens the same view. It opens at the newest message and includes messages from before compaction, with tool activity and compaction summaries collapsed. Hover over the **Pi History** tab to highlight the Pi tab it came from without switching tabs. While the history is open, it updates when its Pi finishes a turn. If you’re at the end, the view follows new messages; if you’ve scrolled up, it keeps your place. Use **Refresh history** to update it on demand. After a restart, the history tab stays in its zone and reloads once its Pi terminal reconnects to the same conversation.

Select text and choose **Source Pi** to quote it into the originating draft without sending it, or choose another open Pi in the same task. In a task, you can also add it to the shared review notes. **Export HTML** opens the native Pi export in your browser; the local file is removed when Workspace quits. If the Pi session was already running before the Workspace update, run `/reload` to load the latest history support.

### Inline images in Pi

Pi can display tool-result images directly in the terminal, including in fullscreen mode. Make sure **Show images** is enabled in Pi’s `/settings`. If Pi was already running before the update, it may need a new process; use **End session**, open a new Pi terminal, and `/resume` the conversation.

Click an image to open **Image preview** beside the terminal. Use the zoom buttons or scroll over the preview to zoom, drag to pan, and choose **Fit image** to reset. Clicking another image reuses the same module. The preview stays open when you scroll away from the image in Pi and returns after an app restart, even if the original terminal is gone.

The terminal uses the [Kitty graphics overlay](src/client/vendor/webterm/README.md) from the legacy app. xterm and its fit addon are pinned to compatible versions because the overlay relies on xterm’s APC parser. The Electron smoke suite checks rendering, the preview controls, and reattachment to the same Pi process through Herdr. This does not change how images are pasted or how the Markdown preview renders them.

### Terminal keyboard

Programs that request the Kitty keyboard protocol get distinct key sequences for shortcuts such as **Shift+Enter**. In Pi, **Shift+Enter** adds a line without sending the message. Programs that do not request the protocol keep the standard xterm keyboard behavior.

### Browse with Pi

In an active task, choose **Open Browser** and enter a web address. If you omit the protocol, the address bar uses HTTPS for external sites and HTTP for loopback addresses such as `localhost:3000`. A page you open yourself stays private until you click **Share with Pi**. If several Pi terminals are attached, **Share with Pi** opens a menu. Hover over a choice or focus it with the keyboard to highlight its tab without switching to it. Select the choice to share. Hover over **Stop sharing** to see which terminal has access and highlight its tab. Switching keyboard focus does not change it.

When Pi has no shared Browser, ask it to open a page, for example: “Open `http://localhost:3000` in Workspace Browser and check the form.” Pi opens the card beside its terminal. A local address (`localhost`, `127.0.0.1`, or `[::1]`) needs no extra confirmation; for other origins, Workspace asks before loading the page. Pi can take a snapshot or screenshot, click, fill text fields, and navigate within the shared origin.

Use **Open Browser** again to add another independent card in the same or a different zone. Browser tabs show the page title, with a globe that turns into a spinner while loading. Long titles are shortened to fit; hover over the tab to read the full title. Moving a card or switching tabs does not reload it. Pi can keep using a shared card in the background without bringing it to the front. Each Pi terminal controls one card at a time. Sharing another card with that Pi moves its access there. A purple Pi cursor follows clicks and fills and stays at its last point between actions in the same turn. It goes away when Pi finishes, the card is hidden, or you interact with the page yourself. A brief outline marks fields filled by Pi. Neither moves your mouse. Reload an existing Pi with `/reload` to pick up the turn-end signal.

**Stop sharing** revokes access to that card without undoing actions already sent. If Pi opens a page afterward, it gets a new card, not access to the old one. Entering an address on another origin also revokes access. While sharing is active, links and redirects to another origin are blocked. After a Workspace restart, Browser cards return to their saved zones and reopen their last URLs when shown. Unsent forms and Pi access do not return. Closing a card removes it from the layout.

Browser cards in the same workspace share a profile that keeps persistent cookies and site data across app restarts. Sites decide how long sign-ins last. The profile is separate from other workspaces and Chrome. Choose **Browser → Clear browsing data…** to sign out and remove site data for the current workspace without removing its cards or saved addresses. Browser blocks popups and downloads.

If a running Pi already has `workspace_browser`, use `/reload` to pick up the updated tool description. If the process predates Browser support, open a new Pi terminal.

### MCP Apps in the Workspace

When a tool opens an MCP App, Workspace adds an **MCP Apps** module for that Pi terminal. In a two-column layout, a terminal on the left opens the module in the existing right zone without moving keyboard focus. Later calls add views to the same list, even when they call the same tool. Switch between views without resetting them, or close them individually. Closing the module closes all its views. Views belong to the live Pi process, not the saved layout or chat history.

Subagents also open views on their lead's task screen, even when their terminal tab is detached. Look for **MCP Apps · <subagent name>**. After updating Workspace, run `/reload` in an existing lead Pi before spawning new subagents. Already running subagents keep their original viewer.

The toolbar shows whether the app is loading, waiting for a tool result, or has received a result. Receiving a result does not mean the app has rendered it. If the app is slow to initialize, Workspace shows a notice and keeps it open so it can recover. Once the tool finishes, **Back to Pi** focuses the source terminal (reattaching a detached subagent if needed) without closing the app.

MCP Apps run in the adapter's sandbox; a view that requests tool access asks for consent inside the module. Sign-in and OAuth are unchanged.

Embedding requires a compatible `pi-mcp-adapter` build that supports the Workspace MCP viewer extension. It is not bundled with the app. If you have a compatible checkout, install its dependencies there and use its own absolute path in Pi's `packages` settings in place of `npm:pi-mcp-adapter`. Leave other package entries untouched. The standard viewer can still be used without this integration.

Reload Pi (`/reload`) after launching the updated Workspace build. Leave `openUi` enabled for each server whose views you want to use. To revert, restore the npm package entry in place of the local path.

### Restart the app from Pi

In a built app started with `npm start`, ask Pi to restart The Workspace. If you changed the app, build it first with `bash tools/run-with-node.sh npm run build`. The `app_restart` tool asks for confirmation after Pi finishes responding. It does not build, commit, or publish anything. If Pi was already open when you installed this update, run `/reload` in that terminal to load the tool.

Only Electron restarts. Pi and Shell keep running in Herdr. If a task or general tab was selected, the app returns to it and reconnects to its terminals. The tool is not available in `npm run dev`.

### Share a live Pi session

Right-click the module tab of a running Pi or subagent and choose **Copy Pi Session Reference**. Paste the reference into another agent conversation. It contains the Herdr terminal address (such as `t7`) and the core ID. For a one-off request to another Workspace Pi, paste the full reference and ask Pi to use `workspace_delegate` in `peer` mode. For a plain terminal message, check that `hc server status` points to the same core before using `hc send t7 "…"`.

Copying does not send anything. The reference points to the live terminal, not to a saved Pi conversation: it stops working when the terminal ends and does not distinguish conversations switched within that terminal.

### Delegate a task to Pi

In a task's Pi terminal, ask Pi to delegate a specific task, for example: “Delegate a read-only review of this diff to a separate Pi, then check its findings.” `workspace_delegate` uses `spawn` to start a subagent, `continue` to send another assignment to it, and `peer` to ask an independent Pi. The app loads the tool in its lead Pi terminals, not in subagents or your global Pi setup. Spawning a subagent requires a task terminal.

To delegate in a different directory, ask Pi to use `spawn` with `cwd`, for example: “Delegate this review in `tasks/my-subtask`.” The path is absolute or relative to the lead Pi’s working directory and can point to any existing local directory. If you omit `cwd`, the worker starts in the lead Pi’s directory. Its tab and reports stay with the lead task, and `continue` reuses the worker without changing its directory. After an app update, run `/reload` in an existing lead Pi to load the updated tool once its pending assignments have reported.

Herdr runs the child in a separate, interactive terminal in the same task directory. A new child opens as a background tab in its parent's zone. The parent's **Subagents** button lists its live children. Each child's **Parent agent** menu has a **Go to parent agent** action. Hover or keyboard-focus a linked agent in either menu to highlight its tab. Select it to focus the existing tab or reopen it in the current zone without rerunning the assignment.

New subagents support the same Workspace features as a lead terminal: MCP Apps, Browser, response previews, history, drafts, questions, alerts, and the app restart tool. Browser still requires an attached terminal and the usual sharing or origin approval. After an update, reload the lead before spawning a new subagent. Let active assignments finish before reloading the lead.

Use `continue` with the original subagent ID to give the same Pi another assignment without losing its conversation. Wait for the child's report before sending it more work. Different children can work in parallel.

When you type a plain-text message in a subagent's terminal, the lead receives your message and the subagent's reply after the worker finishes. That exchange starts a turn in the lead Pi or queues behind its current turn. Attachments and tool output are not forwarded. Forwarding is on by default. To pause it for this subagent, turn off **Forward manual exchanges** in the **Parent agent** menu. The crossed-out arrow indicates that forwarding is off. Turning it back on does not send missed messages. The setting does not affect assignment reports, other subagents, or `peer` requests.

Use `peer` with a copied reference to an independent Workspace Pi on the same local Herdr Core. No new process starts and neither session becomes a subagent. Pi reports a busy target, an unsent draft, or an unsupported session without sending the request. Once accepted, the request expires after five minutes without interrupting the target. Older task Pi processes can load the updated extension with `/reload` after the updated app has started; older general Pi processes that never loaded the extension need a new process.

Both modes return reports without Electron. An idle sender starts a turn on receipt; a busy sender queues the report by default, unless steering was requested. Reloading, switching conversations, or exiting either Pi closes its pending channels; requests are not resumed.

The app uses `hc connect` to attach to terminals, and does not bypass Pi's own project trust prompt. It looks for `hc` on `PATH`, in `~/.local/bin`, and in the usual Homebrew directories on macOS. For custom installs, launch the app with `WORKSPACE_HC_BIN` or `WORKSPACE_PI_BIN` pointing to the executable.

- `src/client`: React renderer, task screens, and generic layout.
- `src/electron`: desktop host, preload, and IPC wiring.
- `src/backend`: Electron-independent backend and in-process message bus.
- `src/shared`: contract used by both sides.

### Tests

Use the Node wrapper from this checkout:

```sh
bash tools/run-with-node.sh npm test
bash tools/run-with-node.sh npm run test:workspace
bash tools/run-with-node.sh npm run test:electron
```

`test:electron` builds once and runs `src/electron/*.test.cjs` sequentially in separate Node processes. Node expands the quoted glob, not the shell. Fixtures use disposable workspaces and Electron profiles, hidden windows, and intercept any test notifications. The existing build and fixtures still need Bash, `cp`, Git, and an Electron-capable desktop session (on Linux, provide a display such as Xvfb). The glob works without POSIX shell expansion; this does not imply native Windows support for the fixtures.

After a build, use `node --test src/electron/<suite>.test.cjs` through the wrapper for a single suite, or add `--test-name-pattern` to focus on one case. Set `WORKSPACE_TEST_HC_BIN` and `WORKSPACE_TEST_PI_BIN` to the installed executables for the opt-in isolated Herdr and offline Pi integrations. The Browser picker and live screen-tab fixtures only need `WORKSPACE_TEST_HC_BIN`; the live MCP Apps smoke test additionally needs `WORKSPACE_TEST_MCP_ADAPTER` set to a local adapter fork checkout with dependencies installed. Protected Jira credential coverage is macOS-only.

PNGs are opt-in via suite-specific variables (`rg 'process.env.WORKSPACE_TEST_.*SCREENSHOT' src/electron`). For example, set `WORKSPACE_TEST_GIT_LAYOUT_SCREENSHOTS=out/git-layout` for Git diff layouts or `WORKSPACE_TEST_BUTTON_SCREENSHOTS=out/button-pilot` for the Inbox button pilot. Both capture two themes at two widths.

### Compact desktop buttons

Use [`Button`](src/client/ui/shadcn/button.tsx) (shadcn/ui Radix Nova) for actions, with an explicit native `type`. The Nova variants and sizes are still available. For dense desktop controls:

- `size="compact"`: 32 px tall with 12 px semibold text and 14 px icons; use for Inbox toolbar, form and card actions.
- `size="status"`: 24 px tall with 12 px regular text and 14 px icons; use in the status bar and its compact popovers.
- `variant="compact-outline"`: transparent with a neutral border, for secondary actions such as Cancel, Edit and Refresh now.
- `variant="compact-ghost"`: muted text with no visible border, for low-emphasis triggers such as status monitors.
- Inbox-only color variants: `inbox-primary` for the solid blue Add and Save, `inbox-open` for the softer blue Open action, and `inbox-done` for the neutral Done action with a green hover. These do not change the neutral Nova `default` or `secondary` variants.

Pair a popover trigger with `<PopoverTrigger asChild><Button … /></PopoverTrigger>` to keep its ref, keyboard behavior and ARIA on one native button. Let `size` define dimensions and `variant` define color and interactive states; use `className` for local toolbar geometry rather than changing shared variants.

Migration boundaries: keep native menus and native select behavior (`NativeSelect` for Git checkout, and Jira). The Git **Split / Stacked** switch is a controlled single-selection `ToggleGroup`; arrows move focus and Enter or Space selects, with no empty state. The sandboxed Git renderer is independent of the app's shadcn controls. Zone tabs and their drag and overflow behavior are not part of this pass.
