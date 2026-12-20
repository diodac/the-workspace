# Pi in The Workspace

Install Pi separately to open Pi terminals. See the [README](../README.md#set-up-on-macos) for desktop requirements.

## Install Pi extensions

Open **Pi → Recommended Extensions…** for Workspace forks and third-party packages. Choose **Copy install command** for a missing package, review its source, then run the command in a shell. Extensions can execute code. Use `/reload` in Pi and **Refresh** in the dialog. The app reads personal package declarations only, not project overrides or runtime status. For a different version or source, review `pi list` before switching.

The app and installer share `tools/pi-recommendations.mjs`. The `pi-tidy` fork and `billion-context` are optional recommendations, not installer defaults. The installer also provides a local `quote-selection` file outside the package list.

With Pi 1.6.1 or newer and the Node version from the [setup guide](../README.md#set-up-on-macos), run this from any directory, even after creating a workspace or starting the app:

```sh
npx --yes --package='<installer .tgz URL or local path>' install-workspace-pi
```

Use the same `.tgz` as for [creating a workspace without a clone](../README.md#create-a-workspace-without-cloning-the-app). From a checkout, run `npm run pi:install` instead. The installer adds `quote-selection` (use `/quote-demo` to try it), `pi-web-access`, `rpiv-ask-user-question`, `rpiv-todo`, `pi-image-paste`, and The Workspace fork of `pi-mcp-adapter` to your personal Pi installation. Use `--quote-only` to install just `quote-selection`. A file you already have at `extensions/quote-selection.ts` and package declarations you already use are kept. Run `/reload` in Pi or start a new session when installation finishes.

[The Workspace fork of `pi-mcp-adapter`](https://github.com/diodac/pi-mcp-adapter/tree/workspace/mcp-apps) enables [embedded MCP Apps](#mcp-apps-in-the-workspace). If another adapter is already configured, the installer keeps it. To switch, run `pi list`, remove the old adapter with `pi remove <source>`, and rerun the installer. The installer does not change Pi’s built-in MCP settings or add servers or credentials. Pi can skip built-in MCP when it sees the adapter’s `/mcp` command; use `pi config` to make the switch explicit. The Workspace’s own extensions load automatically. Extensions managed by other apps, including legacy Herdr add-ons, are not installed here.

## Terminal setup

At startup the app checks `hc --version`. If Herdr Core is missing or unusable, the app offers an installation guide, a retry, or an exit. It looks for `hc` on `PATH`, in `~/.local/bin`, and in the usual Homebrew directories on macOS. For custom installs, launch the app with `WORKSPACE_HC_BIN` or `WORKSPACE_PI_BIN` pointing to the executable.

The app attaches to terminals with `hc connect` and does not bypass Pi's project trust prompt.

Set `app.piScrollSensitivity` in `.the-workspace/settings.json` to tune Pi scrolling (default `6`; accepts numbers between `0.25` and `20`). Edits apply to running terminals without reconnecting; shell scrolling is unchanged.

## Restart Pi after updating

After `pi update` has installed the new version, right-click a main Pi module in a task or a General tab and choose **Restart Pi…**. Workspace checks the saved conversation, stops the old process, and starts a new process in the same module using the installed Pi launcher. The conversation keeps its ID. `/reload` reloads Pi configuration and extensions, not the Pi process.

The current integration shuts down normally and reports specific blockers such as an unsent draft, an open prompt or MCP App, or a `/tree` position that would not survive reopening. Unlike automatic sleep, typing a command such as `/session` does not itself block restart. For older integrations that cannot confirm clean shutdown, Workspace offers **Restart Anyway** only after verifying the existing conversation and matching its current branch to the saved file. That option stops the old idle process even though it cannot check for drafts: save or send any draft first. No command is typed into the terminal.

Restart is not available for subagents and requires that Pi have no live child terminals. If a replacement cannot start, use **Reconnect** in the same module to retry the saved conversation. Terminal scrollback and active Browser sharing do not carry over.

## Sleep and resume

A task’s main Pi can exit normally after at least 15 minutes both idle and detached. A hidden tab with an attached terminal is not detached. Pi stays running if the app cannot verify the saved conversation and its current branch, or if there is a draft, pending work, an open prompt or MCP App, or a live child terminal. Shells and general tabs are not put to sleep. A sleeping module in the saved task layout resumes its exact conversation when the task reopens. If you removed the module with **Detach Session**, use **Resume Pi** in that task. The terminal redraws the conversation; it does not restore the old scroll position or terminal-only output. Existing Pi processes need the updated integration (use `/reload` after updating the app).

## Pi response previews

In a Pi 1.6 terminal started by this build on macOS or Linux, click **Open in Workspace** beside an answer to open a read-only Markdown preview with tables and clickable web links. Use **Copy formatted** for the whole answer, or select a passage and press **⌘C** (macOS) or **Ctrl+C** (Linux). Paste into a rich-text editor to keep formatting and links. **Copy Markdown** copies the original Markdown instead.

This also works when you `/resume` a conversation that predates the preview extension. Pi extensions are installed in the app profile at stable paths so `/reload` keeps working after a rebuild. Existing Pi processes started without the extension must be relaunched; resuming does not require rewriting the conversation.

When a screen has exactly two zones side by side, opening a Pi answer or terminal image from the left selects its preview tab in the right zone without shifting keyboard focus to it. Outside that layout, a new preview opens beside the source. If the preview is already open, the app selects it where it is.

## Create links from Pi

Ask Pi for a clickable link to a **task** (give its ID), a **terminal** it started (give the local Herdr ID), or a **live Pi session** (paste the deeplink from **Copy Pi Session Reference**). Pi uses `workspace_link` and returns a Markdown link. The tool does not open a view or send a message; you decide whether to click.

Task and live Pi links work in the Pi terminal and in rendered Markdown inside The Workspace. A live Pi link selects the existing tab or reattaches the running session in its own task or general tab. It does not resume a saved conversation, start another agent, or contact the target Pi. An expired link reports that the session is unavailable. Use `workspace_delegate` if you want Pi to send a request to the other agent.

## Watch a terminal from Pi

Ask Pi to show a running command it started in a local Herdr terminal, such as a CI watcher. Click **Open terminal …** in the source Pi terminal to open a live preview beside Pi. The link only works there and only while the child terminal is still running.

The preview is read-only: it does not send keys, resize the running terminal, or end the command when you close the tab. Clicking the same link again selects the existing preview, and preview tabs are not restored on app restart. This requires Herdr Core with observer support. After updating The Workspace, run `/reload` in existing Pi sessions to load `workspace_link`. Existing terminal links still work.

## Full conversation history in Pi

Right-click a Pi tab and choose **Open Conversation History** to open **Pi History** alongside the terminal, even before compaction. After Pi compacts the active conversation branch, a history icon next to the tab’s close button opens the same view. It opens at the newest message and includes messages from before compaction, with tool activity and compaction summaries collapsed. Hover over the **Pi History** tab to highlight the Pi tab it came from without switching tabs. While the history is open, it updates when its Pi finishes a turn. If you’re at the end, the view follows new messages; if you’ve scrolled up, it keeps your place. Use **Refresh history** to update it on demand. After a restart, the history tab stays in its zone and reloads once its Pi terminal reconnects to the same conversation.

Select text and choose **Source Pi** to quote it into the originating draft without sending it, or choose another open Pi in the same task. In a task, you can also add it to the shared review notes. **Export HTML** opens the native Pi export in your browser; the local file is removed when Workspace quits. If the Pi session was already running before the Workspace update, run `/reload` to load the latest history support.

## Inline images in Pi

Pi can display tool-result images directly in the terminal, including in fullscreen mode. Make sure **Show images** is enabled in Pi’s `/settings`. If Pi was already running before the update, it may need a new process; use **End session**, open a new Pi terminal, and `/resume` the conversation.

Click an image to open **Image preview** beside the terminal. Use the zoom buttons or scroll over the preview to zoom, drag to pan, and choose **Fit image** to reset. Select **Copy image** to copy the full-size image to the clipboard as a PNG, regardless of zoom. Clicking another image reuses the same module. The preview stays open when you scroll away from the image in Pi and returns after an app restart, even if the original terminal is gone.

The terminal uses the [Kitty graphics overlay](../src/client/vendor/webterm/README.md) from the legacy app. xterm and its fit addon are pinned to compatible versions because the overlay relies on xterm’s APC parser. The Electron smoke suite checks rendering, the preview controls, and reattachment to the same Pi process through Herdr. This does not change how images are pasted or how the Markdown preview renders them.

## Terminal keyboard

Programs that request the Kitty keyboard protocol get distinct key sequences for shortcuts such as **Shift+Enter**. In Pi, **Shift+Enter** adds a line without sending the message. Programs that do not request the protocol keep the standard xterm keyboard behavior.

## Start Pi in another task

From a lead Pi, including one in a general tab, ask: “Start a new Pi in `my-task` and have it review the brief.” `workspace_start_task` starts an independent Pi in the active task’s directory and sends your assignment as its first prompt. By default the target task tab opens in the background. To keep the new Pi next to the caller, ask to start it in the current task tab (`placement: "source-tab"`). The target must be nested under the caller’s task. The new terminal runs in the nested task’s directory without opening its own top-level tab or interrupting the caller. Use the returned link to jump directly to the new session.

To continue an earlier conversation instead, give the lead agent its exact saved Pi session ID and ask it to open it. `workspace_resume_pi` reuses a running conversation in the active workspace, or resumes the original history if Workspace has a saved conversation record. It opens the source task or general tab and returns a saved-conversation link plus the live `workspace://pi/live/<coreId>/<terminal>` link. It does not send anything. If you also ask the agent to pass along a link or a message, it can use the live link with `workspace_delegate` in `peer` mode. Run `/reload` in existing lead terminals after updating Workspace to load the new tool.

Creating a task does not start Pi on its own. The tool requires an explicit request to start a new session and does not send anything to an existing conversation. The new session does not forward results to the caller; follow its conversation in the task or in the Inbox. Use `workspace_delegate` from a task terminal when you need a child that reports back automatically. After updating The Workspace, run `/reload` in the calling Pi to load the new tool.

## Delegate a task to Pi

In a task's Pi terminal, ask Pi to delegate a specific task, for example: “Delegate a read-only review of this diff to a separate Pi, then check its findings.” `workspace_delegate` uses `spawn` to start a subagent, `continue` to send another assignment to it, and `peer` to ask an independent Pi. The app loads the tool in lead Pi terminals and subagents with delegation enabled, not in ordinary workers by default or your global Pi setup. Spawning a subagent requires a task terminal.

To delegate in a different directory, ask Pi to use `spawn` with `cwd`, for example: “Delegate this review in `tasks/my-subtask`.” The path is absolute or relative to the lead Pi’s working directory and can point to any existing local directory. If you omit `cwd`, the worker starts in the lead Pi’s directory. Its tab and reports stay with the lead task, and `continue` reuses the worker without changing its directory. After an app update, run `/reload` in an existing lead Pi to load the updated tool once its pending assignments have reported.

Herdr runs the child in a separate, interactive terminal in the same task directory. A new child opens as a background tab in its parent's zone. The parent's **Subagents** button lists its live children. Each child's **Parent agent** menu has a **Go to parent agent** action. Hover or keyboard-focus a linked agent in either menu to highlight its tab. Select it to focus the existing tab or reopen it in the current zone without rerunning the assignment.

New subagents support the same Workspace features as a lead terminal: MCP Apps, Browser, response previews, history, drafts, questions, alerts, and the app restart tool. Browser still requires an attached terminal and the usual sharing or origin approval. When upgrading from a version without delegation recovery, let pending assignments finish before the first `/reload`.

A subagent can sleep after at least 15 minutes idle and detached once its parent acknowledges its assignment report. A hidden but attached tab stays running. An independent thread that has never reported an assignment stays running too. Drafts, open prompts, MCP Apps, pending work and child terminals prevent sleep. To enable this for existing agents, run `/reload` in both the parent and child after updating the app.

The running parent keeps the sleeping child’s ID. `continue` starts a new terminal with the original saved conversation and sends the new assignment once. If the saved branch changed, the parent refuses to send the assignment. Automatic wake requires the original parent process; ending that process loses the automatic wake link. Manually ending a running child is not sleep.

Use `continue` with the original subagent ID to give the same Pi another assignment without losing its conversation. Wait for the child's report before sending it more work. Different children can work in parallel. The lead's tool guidelines recommend self-contained assignments, separate writers, independent review and verification; they do not grant permission to delegate.

To correct a running child, ask the lead to steer it. `workspace_delegate` takes `mode: "steer"`, the exact `assignmentId` and a correction in `task`. The child adds it at the next completed turn boundary, not in the middle of a tool call. Only one correction can be queued at a time. This is separate from `delivery: "steer"`, which controls when the **lead** sees the report.

To stop that work, use `mode: "cancel"` with just `assignmentId`. This requests a Pi interruption, not a terminal kill or a rollback. Wait for the final report before reusing the child. Both controls are limited to the lead's active assignment, not peers or manual work. The initial assignment ID equals the child ID; every `continue` returns a new assignment ID. A same-session `/reload` preserves these assignment IDs.

When you type a plain-text message in a subagent's terminal, the lead receives your message and the subagent's reply after the worker finishes. That exchange starts a turn in the lead Pi or queues behind its current turn. Attachments and tool output are not forwarded. Forwarding is on by default. To pause it for this subagent, turn off **Forward manual exchanges** in the **Parent agent** menu. The crossed-out arrow indicates that forwarding is off. Turning it back on does not send missed messages. The setting does not affect assignment reports, other subagents, or `peer` requests.

Use `peer` with a copied reference to an independent Workspace Pi on the same local Herdr Core. No new process starts and neither session becomes a subagent. Pi reports a busy target, an unsent draft, or an unsupported session without sending the request. Once accepted, the request expires after five minutes without interrupting the target. Older task Pi processes can load the updated extension with `/reload` after the updated app has started; older general Pi processes that never loaded the extension need a new process.

Both modes return reports without Electron. An idle sender starts a turn on receipt; a busy sender queues the report by default, unless steering was requested. For parent–child delegations, `/reload` in the same running Pi conversation restores the live child registry, outstanding assignments and delivery modes, delegation permission and manual forwarding state. A child retries an unacknowledged assignment report for up to five minutes after a transport failure. Repeated delivery of the same child/assignment pair is acknowledged without starting another parent turn. The handoff is kept in process memory, not in a separate report file. For connections already lost on an older version, use **Reconnect** below. Switching conversations, forking or exiting Pi ends the connection. One-off peer requests, direct messages and manual exchanges in transit are not retried.

### Separate threads and nested agents

Ask the lead to “split the database discussion into a separate thread I’ll take over.” It uses `spawn` with `detached: true`, a short topic-specific handoff in `task`, and no `delivery`. This starts a new conversation, not a copy of the full transcript. It remains in the tab hierarchy, but there is no initial assignment to wait for, steer, or cancel. The initial answer is not sent to the parent and **Forward manual exchanges** starts off. Turn it on for future manual exchanges. A later explicit `continue` is a new, reportable assignment.

For a single answer, use **Parent agent → Send to parent…**. The dialog lists up to 50 completed replies on the current branch, newest first, and previews the selected reply in Markdown. You can also use **Send to parent…** in a live child’s Pi response preview to select that exact reply. If it is unavailable, the dialog does not substitute a newer one. Review the selection and press **Send**. You can add a comment (up to 2,000 characters) explaining the context. Only that comment and the chosen answer go to the immediate parent, not the user question or tool output. Long replies are marked and truncated at the report limit. This starts or queues a parent turn without changing forwarding. Like automatic forwarding it needs the original parent connection; switching conversations breaks that connection.

By default a root (depth 0) may grant a child (depth 1) permission to start its own workers (depth 2). Set `app.agentDelegationMaxDepth` in `.the-workspace/settings.json` to an integer from 1 to 8. `1` restores flat delegation. **Detached threads can delegate by default when depth permits.** Ordinary assignments default to no delegation. Pass `allowDelegation: false` to restrict a thread or `true` to request a coordinator explicitly. At the depth limit an implicit grant falls back to a leaf; an explicit request for a coordinator fails.

**After a reboot**, the original parent conversation supplies the names for its saved child tabs. Select a tab to resume that child with its original history and ID. Hidden tabs don’t start processes. Workspace checks the spawn result on the current branch and the first user message in the saved Pi history. It skips ambiguous or missing histories and does not replay interrupted assignments. Manual forwarding and further delegation start off. For nested children, resume the coordinator first and enable delegation on it. Recovery requires Pi’s default per-directory session layout. For a parent still running an older integration, use **Restart Pi…** on its tab once after updating Workspace.

**Reconnect an older thread.** After updating the app, run `/reload` in the original parent and the idle child. In the parent’s **Subagents** menu click **Reconnect** next to the child. For a nested tree, work from the root down. Both terminals must still be live in the same task. Workspace checks the Herdr relationship, the original spawn result on the parent branch and the matching launch prompt on the child branch. It refuses forks, unrelated conversations and pending assignments. A recovered legacy session starts with delegation and manual forwarding off. Nothing is replayed: check the parent history before sending a missing reply via **Send to parent…**. You can now use `continue` with the original child ID.

In the child's own tab, open **Parent agent → Allow creating subagents** to grant or revoke permission. The same setting appears as **Delegation on/off** under **Subagents** in its immediate parent. This does not change manual forwarding or start any work. Enabling takes effect for the next turn. Disabling blocks new spawns and assignments, without cancelling existing work. **Depth limit** means the child cannot be granted another level. Older terminals without this control need a new child session. If the user asks for delegation and it is unavailable, the agent should explain the restriction instead of doing the work itself.

An authorized coordinator can grant the next level only within its inherited ceiling. Lowering the setting blocks new launches beyond it, without terminating existing agents; raising it does not expand existing grants. The limit controls Workspace delegation, not shell access.

Each coordinator has both **Parent agent** and **Subagents** menus. Child reports go to the direct parent, not the root. When a coordinator finishes a turn while waiting for its own assignments, its upstream report waits for the subsequent turn after their reports arrive. Corrections and cancellation target direct assignments only; they do not cascade. Only leads can send or receive `peer` requests.

### Message a parent or child

Ask “Tell the parent we chose API v2” or “Ask the reviewer which cases are covered.” `workspace_message` targets `parent` or an immediate child UUID. Even a leaf or detached thread can message its parent. The system prompt refreshes subagent and parent identity, depth, delegation and manual forwarding state on each run. Start fresh children after updating the extension; the connection is tied to the original sessions.

`send` delivers context without a return message. `ask` returns the recipient’s final answer automatically, with a five-minute timeout including queue time. Messages wait for idle rather than interrupting work. Mixed input or an interrupted answer results in a status instead of forwarding unrelated text. A queued note is not a delivery guarantee if the session closes. No history is attached; these are not assignments and do not change manual forwarding. The tool is for explicit user requests, not automatic exchanges. Agent messages do not authorize actions or more messages.

### Choose models for delegated work

Add `app.agentDelegationPresets` to the workspace’s `.the-workspace/settings.json`. Merge this example into the existing file and replace `provider/model` with a model ID available in your Pi setup:

```json
{
  "version": 1,
  "app": {
    "agentDelegationMaxDepth": 2,
    "agentDelegationPresets": [
      {
        "taskType": "code-review",
        "model": "provider/model",
        "thinking": "high",
        "description": "Review a diff for regressions and missing tests."
      }
    ]
  }
}
```

Use a unique `taskType` per preset. `description` helps the lead match a request to a preset; it is optional. `thinking` is optional and accepts `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, or `max`, subject to model support.

The lead sees the preset names and descriptions before each turn. When asked to delegate, it can pick a matching `taskType`; `spawn` looks up the model and thinking in the current settings. You can ask for a preset by name or explicitly override its model or thinking. If nothing matches, Pi uses its normal startup settings unless you request a specific model or thinking level. Selecting a preset does not change the lead or an existing `continue` or `peer` session.

Edits take effect on the next turn. Lead terminals started before this feature need a new Pi process; reconnecting or running `/reload` in the old process does not add the workspace settings path.

## Find open Pi agents

Ask Pi to find an open agent by tab title or task ID. `tool_search` loads `workspace_agents` on demand; without tool search, this tool is unavailable. No tab list is added to the prompt. `list` and `search` return other attached Pi sessions on the same core, including background tabs but not detached, sleeping or closed sessions. Pages default to 30 results for `list` and 10 for `search`. Set `limit` (1–100) to change the page size. To continue, pass `nextOffset` as `offset` with the same scope and query. By default lookup stays in the caller's task or General tab. Leads can request `scope: "workspace"`; subagents cannot.

Use `info` with the short ID and the same scope to get a live reference and applicable contact targets. Lookup never opens a tab, reads conversation history or sends a message. Normal delegation permissions and user authorization still apply.

## Share a live Pi session

Right-click the module tab of a running Pi or subagent and choose **Copy Pi Session Reference**. The clipboard contains just `workspace://pi/live/<coreId>/<terminal>`. The same link opens the live Pi tab when clicked in Workspace and can be passed as `target` to `workspace_delegate` in `peer` mode. `workspace_link` also accepts it for `kind: "pi"`. Existing `Pi session: Herdr terminal … (core ID: …)` references still work for both tools. The core and terminal must still match a live Pi; a bare terminal address is not a peer target.

Copying does not send anything. The reference points to the live terminal, not to a saved Pi conversation: it stops working when the terminal ends and does not distinguish conversations switched within that terminal.

## Browse with Pi

Choose **Browser** in an active task or General Pi tab and enter a web address. If you omit the protocol, the address bar uses HTTPS for external sites and HTTP for loopback addresses such as `localhost:3000`. A card you open this way starts unshared. Pi cannot read or interact with it until you choose **Share with Pi**. **Share with Pi** always opens a menu, even if only one attached Pi can use the Browser. Hover over a choice or focus it with the keyboard to highlight its tab without switching to it. Select a terminal to share; opening or dismissing the menu grants nothing. Sharing this card does not stop access to any other card. Hover over **Stop sharing** to see which terminal has access and highlight its tab. To move access to a different Pi, stop sharing on that card and explicitly share it with the other terminal. Switching keyboard focus does not grant or move access.

**Ctrl+left-click** an HTTP(S) hyperlink in Pi’s terminal or a Workspace Markdown preview to open a separate Browser card and explicitly share it with Pi. On macOS, use **⌘+click**; macOS can reserve Ctrl+click for the context menu. A terminal link shares with that terminal if it supports Browser; it never shares with a different Pi instead. From Markdown, Workspace shares with the only eligible Pi in that task or General tab, opens **Share with Pi** to choose among several, or leaves the card unshared if none is attached. It shares only after the page finishes loading on the clicked origin, and leaves the card unshared if the navigation crosses an origin even if it redirects back. Ordinary clicks and Workspace, terminal and Canvas links keep their current behavior. A General Pi started before Browser support was added to General tabs needs a new terminal to participate.

Click a relative file link in a Pi terminal to open its text preview in **Files**. The path is relative to the directory Pi started in (which can be a worktree for a subagent). The destination must be inside the active workspace and cannot be a symbolic link. Links with a section fragment open the file, not the section.

The same shortcut works on ordinary HTTP(S) links in the main page of an existing Browser card. It uses the same Pi selection as Markdown. Workspace checks that the mouse pressed and clicked the same link with the same destination; it does not share links from script-opened windows or follow a destination swapped during the click. Downloads, links in embedded frames, and native popup children do not use the shortcut. For those surfaces where a link menu is available, right-click and choose **Open link in Browser (unshared)**, then review the page before using **Share with Pi**. Both routes open a separate GET without the original opener or referrer. The destination uses the normal workspace profile and can use existing cookies for its site.

When Pi has no shared Browser, ask it to open a page, for example: “Open `http://localhost:3000` in Workspace Browser and check the form.” The first card opens in that Pi’s task or General tab, even if the screen is inactive or its terminal view is detached. Workspace does not select the screen or focus the terminal. A live task can reopen in the background; a General tab must still exist. A local address (`localhost`, `127.0.0.1`, or `[::1]`) needs no extra confirmation. For other origins, Workspace asks before making the request. Pi can navigate within the shared origin and interact with the page.

Use `{"action":"list"}` to get `{ "cards": [...] }` with the `cardId`, title and URL of each card currently shared with this terminal. Unshared cards and cards shared only with other terminals are not listed. Pass that exact `cardId` with each action on the card, including `open` to navigate it. There is no global or visually selected target. An explicit ID that is not shared always fails, even for `open`. An unqualified `open` creates a new card only when the terminal has no grants; it cannot open another card while one is shared. Additional cards can be opened and shared from the UI.

For compatibility, Pi can omit `cardId` while it has a single grant and has not held overlapping grants for this live terminal in the current workspace window. Once grants overlap, Pi must identify the card even if only one remains. `list` never selects a card. IDs identify a live grant, not a saved tab: stopping and starting sharing issues a new ID. Refs and screenshot IDs are valid only for their own card, grant, page and Pi conversation. Take a fresh snapshot or screenshot after switching Pi conversations or reloading the extension.

When the Pi conversation ends or changes, Workspace cancels its unfinished Browser work. The next conversation must wait, even for `list`, until Browser calls already submitted by the old one have settled and released the card. Detaching or reattaching a terminal view does not skip that wait. It does not change grants while the same Pi process remains live. Unsent input steps are skipped. Input or navigation already handed to Chromium can still take effect before that boundary; Workspace does not undo it or stop later timers, network activity, or other effects started by the page. A cancelled `wait` can report the cancellation before its final read has finished; the card remains busy until that read and its cleanup finish. Within the same conversation, a busy card does not block activity on other cards. If a page is stuck, close its card rather than retrying input.

### Use Playwright locators

On a shared card, start with `aria-snapshot` to read Playwright’s accessibility tree. Use `locator` to act on a role and accessible name, label, text, placeholder, `data-testid`, or CSS selector. No screenshot or fresh control ref is needed. A locator can be a chain from an outer region/dialog to its target:

```json
{"action":"locator","cardId":"<ID from list>","operation":"click","locator":[{"by":"role","role":"dialog","name":"Edit feature"},{"by":"role","role":"button","name":"Save"}]}
```

Each step defaults to an exact match; use `exact: false` for a substring, or `nth` (zero-based) to disambiguate matches. `aria-snapshot` can use the same locator to read a smaller part of a page. Operations include `click`, `dblclick`, `fill` (`text`), `press` (`key`), `hover`, `check`, `uncheck`, `select` (`option: {label}` or `{value}`), `scroll-into-view`, `count`, and `wait` (`state`: `visible`, `hidden`, `attached`, `detached` or `enabled`). Input operations wait for the element to become actionable and scroll it into view. They don't retry input already sent. Use `timeoutMs` to change the five-second default (maximum 30 seconds).

These actions run on the same live card you shared. They don't expose JavaScript evaluation, cookies, other origins, popup tabs or iframes. Password and file inputs are excluded from locator actions; the existing fill-only password flow is unchanged. The tree is bounded and omits link URLs. Use screenshots when the task itself is visual.

### Use the original snapshots and refs

- `snapshot` reads page text and lists recognized controls with temporary `ref` identifiers. Use a fresh control ref for `click`, `fill`, `press`, `hover`, or `select`. Checkboxes and switches report `checked` (`true`, `false`, or `"mixed"` for indeterminate checkboxes). An invalid control reports `invalid: true`; native constraints can flag an empty required field even before submission. The optional `validationMessage` comes only from visible error text linked by `aria-errormessage`, not the browser's native or custom validity string. The snapshot limits messages and lists up to 30 invalid controls without refs separately in `validation`. Page or form text can also contain errors that are not linked to a field.
- An unscoped snapshot lists discoverable visible forms and dialogs in `scopes`. Pass `scope: {"type":"form","name":"Study details"}` or `scope: {"type":"dialog","id":"edit-dialog"}` to narrow text, controls and validation to descendants. Use one exact, case-sensitive name shown in `scopes` or a DOM id, not both. Linked labels and errors are read inside the scope. The scope's own name can come from its `aria-label` or a visible `aria-labelledby` target within it; otherwise use its DOM id. The text field and linked metadata skip hidden branches, including text under `opacity: 0`. A text source such as a `display: contents` label may still supply visible text without a box of its own. This is a bounded DOM reading, not a pixel-level visibility check for clipping, overlap, or scrolling. It applies basic CSS `text-transform` (`uppercase`, `lowercase`, `capitalize`), but does not reproduce all CSS whitespace, transformation or language-specific casing rules. A missing or ambiguous scope is an error, not a fallback to the whole page. A scoped snapshot replaces older refs just like an unscoped snapshot. While a modal dialog is active in the main document, snapshots omit interactive refs for its background, but keep the ordinary text and scope readings. If multiple dialogs are modal or Browser cannot reconcile the modal state during the check, snapshots omit all interactive refs and `select` and `scroll` refuse to act. A dialog in an iframe does not restrict the main document; Browser does not expose refs from inside iframes.
- Custom dropdowns can expose their open options for clicking. Native selects and the standard Tom Select and Slim Select widgets report `selectedOptions` (labels and values) separately from search text and keyboard highlighting. Take a fresh snapshot to verify the committed selection.
- `fill` writes to an editable text control using a fresh ref. On a shared page, visible writable password inputs appear under the generic label `Password`, with a fill-only ref. Browser does not read or return their values, field-specific labels, or validation details, and the fill reply does not echo the input. Use a separate submit control to submit the form. Hidden and file inputs remain unavailable. This is not redaction: the site can display what was entered, and `fill` text is a Pi tool argument that can appear in the Pi conversation history. Type passwords yourself if you want to keep them out of Pi.
- `press` focuses the referenced control and sends a key such as Enter, Tab, Escape, or an arrow key. It does not support browser shortcuts or modifier combinations.
- `scroll` takes a `direction` (`up`, `down`, `left`, or `right`) and optional integer `pixels` (1–1200 CSS pixels, default 600). Omit `ref` to scroll the page viewport. For a panel, use its ref from the snapshot's `scrollRegions`, which lists up to 20 recognized regions with a label and scrollable axes. Scoped snapshots only list regions in the scope, including the scope itself. A panel ref only works with `scroll`. Only the specified target is scrolled; reaching a panel boundary does not scroll its parent. If the body supplies the viewport's overflow, it is not listed as a separate panel. While a modal dialog is active, only regions within that dialog can be scrolled. A panel must have a reachable point on its own surface or on a light-DOM descendant: bring it into view and remove any covering overlay first. For viewport scrolling, a CSS overlay by itself does not lock the page; Browser does not infer modality from styling. Page layout and scroll snapping can affect the actual distance.
- `hover` takes a control `ref` and moves the Browser pointer without clicking, focusing, or scrolling. The control must be in view and not covered at the target point. Scroll first if needed, then take a fresh snapshot to inspect any revealed controls or text.
- `select` takes a native single-select control `ref` and the exact option `value` (not its label; case and whitespace matter, and `""` is allowed). Browser must be able to hit the select itself in the viewport, so bring it into view and uncover it first. The value must match exactly one enabled, non-hidden option; options in disabled optgroups are unavailable. A snapshot's `availableOptions` lists up to 20 eligible choices per native single-select and 60 across the snapshot. It includes only unambiguous values of up to 160 characters, without truncating them. To select an unlisted choice, you need to know its exact value already (up to 4096 characters). A changed choice emits synthetic `input` then `change` (`isTrusted: false`); the tool does not submit the form or open the dropdown, and sites can ignore these events. Multiselects and custom dropdowns are not supported by this action; use the custom widget's visible controls instead of its hidden backing select. Verify the result via `selectedOptions` in a fresh snapshot (reported values are limited to 160 characters).
- `screenshot` returns the viewport image and its dimensions. When there is no suitable ref, `click-point` can use a point in that image with its `screenshotId`. Coordinates are pixels of the returned image from the top left. The screenshot must belong to the current share, expires after two minutes, and is invalidated by input or navigation. A point is rejected if the page moved, looks different, or the point is inside an embedded frame. On animated pages, prefer refs or keyboard input.

After filling and clicking Save, use a read-only `wait` instead of repeatedly requesting snapshots. For example:

```json
{"action":"wait","scope":{"type":"form","name":"Study details"},"until":{"kind":"text-present","text":"Changes saved"},"timeoutMs":8000}
```

- `text-present` or `text-absent`, with `text`: looks for a case-sensitive substring using the same DOM text visibility rules as `snapshot`, with whitespace collapsed.
- `element-gone`, with `id`: a known DOM id (not a CSS selector). Matches when no element with that id inside the scope has a visible layout box (for example, all are removed, `display: none`, or `visibility: hidden`; opacity alone does not count). If a page repeats an id, any visible match keeps the wait pending.
- `control-ready`, with `label`: an exact, case-sensitive label as in a snapshot. No ref is needed; the control can start disabled, read-only or missing. A snapshot can list visible disabled or inert controls by label in `unavailableControls`, without refs. A matching control must be visible and available to Browser automation (not disabled, inert or read-only). It cannot match a control in the background of an active modal or when Browser cannot safely identify a single interactive modal. Use a scope to disambiguate labels. This does not test whether another element covers the control or guarantee an input action will succeed.

`wait` checks the current state, so it can succeed immediately if the condition is already true. Its default timeout is 5,000 ms (`timeoutMs` accepts integers from 1 to 30,000). A timeout reports the condition kind and elapsed limit. The wait stops if Pi cancels it, sharing is revoked, the card closes, or the main page navigates (including within the same origin or a URL change within the document). A scoped wait also stops if the scope disappears or becomes ambiguous; to wait for a dialog to disappear, use an unscoped `element-gone` with the dialog's id. A wait never grants access or sends input. Take a fresh snapshot after it matches to check the resulting field values reported by Browser, validation and status text.

### Diagnose a local development page

Use `{"action":"diagnostics","cardId":"<ID from list>"}` on a loaded, shared loopback page (`localhost`, `127.0.0.1` or `[::1]`). The ID is required even for one shared card. After setup, the action observes **new** events for up to two seconds; it does not replay errors from page load or earlier interactions. An event must both occur and reach the observer within that window; events without a usable timestamp are omitted. A problem must recur during the observation, for example through a developer's manual input or the page's own polling. The card is busy during the read; other shared cards are independent.

The result contains `limited` and an `errors` array of counts: `source: "page"` with type `console-error` (`console.error`) or `exception` (uncaught JavaScript error), or `source: "request"` (Fetch/XHR) or `"resource"` (such as a script, stylesheet or image) with type `http` and a 4xx/5xx `status`, or type `transport` for selected connection failures. HTTP status refers to received response metadata, not successful delivery of a response body. Only events attributed to the approved origin in the main document are eligible. In-flight requests that started before observation, redirects, child frames, other origins, workers, main-document loads, cancellations and policy/CORS blocks are not covered. Service-worker responses are not counted. A script executing in the main document has that document's privileges; this is not a script provenance audit. Events with unknown attribution are omitted. An empty result is not proof that the page has no errors.

Diagnostics returns only the fixed categories, status numbers and counts; no console text, exception message, stack, paths, URLs, request/response bodies, headers or cookies. It keeps no diagnostic history. Events are discarded if the read is cancelled, sharing is stopped, the conversation ends, the main document navigates, or the target cannot be verified. Setup and final target verification have separate time limits (one second and half a second respectively); a timeout returns an error, not partial results. `limited: true` means observation stopped at a bound (32 failures, 128 tracked requests in flight or a request-start budget). A card cannot start more than one observation every two seconds.

Use **Browser** again to add another card in the same or a different zone. Browser tabs show the page title, with a globe that turns into a spinner while loading. Long titles are shortened to fit; hover over the tab to read the full title. Moving a card or switching tabs does not reload it. Pi can keep using a shared card in the background without bringing it to the front, even after **Detach Session**. **Stop sharing**, closing the card (including closing its screen), ending Pi, changing workspaces, closing the Workspace window, or clearing browsing data revokes access. A task becoming unavailable or archived, moving directories, or having its directory replaced also revokes access and cancels pending Browser opens. Making a task available again can reconnect its live Pi, but does not restore sharing. Each card can be shared with one Pi terminal, and a terminal can have several independently shared cards. A purple Pi cursor follows clicks and fills and stays at its last point between actions in the same turn. It goes away when Pi finishes, the card is hidden, or you interact with the page yourself. A brief outline marks fields filled by Pi. Neither moves your mouse. Reload an existing Pi with `/reload` to pick up the turn-end signal.

**Stop sharing** revokes access only to that card without undoing actions already sent. If no grants remain and Pi opens a page without an ID, it gets a new card, not access to the old one. When you enter an address, follow a link, or your navigation redirects to another origin, the card continues to load, but Pi’s access is revoked before the new page is available. Pi’s explicit `open` is stricter: it cannot open another origin directly, and a cross-origin redirect is stopped before requesting its destination. On an existing shared card the original page stays shared; on a newly opened card the failed command returns no card ID and leaves it unshared. After a Workspace restart, Browser cards return to their saved zones and reopen their last URLs when shown. Unsent forms and Pi access do not return. Closing a card removes it from the layout.

Browser cards in the same workspace use one profile that keeps persistent cookies and site data across restarts. Sites decide how long sign-ins last. The profile is separate from other workspaces and your default browser. Sharing controls Pi’s access to a card and its origin; it does not isolate a site’s cookies, storage or communication between pages. Downloads from a Browser page open a system save dialog, including when a Pi action starts the download. You choose the file location or cancel; the Browser tool does not read the file, report its path, or select a file for upload. Tabs restored from the former temporary manual mode start blank once: their old URLs and session data are not imported, and they work like other Browser tabs from then on.

Use the clock button beside the address bar to see or clear this workspace’s Browser history. Suggestions come only from this local history; typing or highlighting a suggestion makes no network request. Use ↑/↓ and Enter or click an option to open it. Escape dismisses suggestions without changing what you typed. Enter with no option selected opens the typed address. If the page navigates independently, the bar keeps an active edit until you leave the field, then shows the current address.

History records only the final HTTP(S) origin (scheme, host and port) and time after an address explicitly submitted in the toolbar finishes loading successfully. An address rewrite within that loading document (such as `replaceState` removing a query string) does not add or cancel a visit. It does not record paths, query strings, fragments, credentials, or page titles. A hostname itself can still be sensitive. History does not record failed, stopped or replaced loads, links followed inside pages, Back/Forward, reloads of a loaded page, restored cards or Pi actions. Pi’s Browser tool cannot access it. History is shared between cards, persists in the local app profile, and keeps at most 200 distinct origins, newest first, for 30 days (pruned on the next read or write).

**Clear history** in the history panel only clears that history. It is available even when the list is empty and discards visits that are still loading without stopping their pages. **Browser → Clear browsing data…** also signs you out, clears cookies and site data, and revokes Pi access for the current workspace. Neither clears the cards’ saved addresses: those still reopen the full URL, as before.

When Pi supports deferred tools and `tool_search` is available, the model initially gets a short Browser discovery hint instead of the full schema. Searching for `workspace_browser` loads it on demand. Older Pi versions and sessions without `tool_search` keep the direct tool. Sharing a card does not load the schema.

Before each regular Pi model request, the Browser extension can include up to eight cards currently shared with that Pi. It sends only the card IDs and HTTP(S) origins (scheme, host and port), never page titles, page contents, paths, query strings, fragments, or credentials. **Share with Pi** does not start a model turn or write to conversation history. After **Stop sharing** or another revocation, the next context omits that card. `workspace_browser list` remains the authoritative way to check current access.

After the first automatic Browser context block, the extension asks Pi’s built-in prompt-cache warmer not to replay any requests for the rest of that Pi launch. Pi’s decision hook cannot identify which request it would replay. No settings are changed. This does not control third-party extensions or provider retention of data already sent.

The automatic context and cache-warming guard are verified with Pi 1.7.0 and 1.8.0 and need the updated Workspace host and extension. When the channel is unavailable, the lookup times out, or a previous conversation is still draining, Pi continues without the block rather than using a cached list. Use `/reload` in a running Pi that already has `workspace_browser` to load the updated extension. If the process predates Browser support, open a new Pi terminal.

### Find text on a page

Press **⌘F** on macOS or **Ctrl+F** on other supported desktop platforms when a Browser card, its selected tab, or its page has keyboard focus. You can also click **Find on page** in that card’s toolbar. Search is case-insensitive. The bar shows the current match and total; use the arrow buttons or **Enter** / **Shift+Enter** in the search field to move between matches.

**Escape** or **Close find** clears the highlights. Navigating or hiding the page (for example by switching tabs or opening the history panel) also clears the search. Find does not change the address or Browser history. The query stays local to Workspace and Chromium: it is not saved, sent to the site, or exposed to Pi. It does not change which cards are shared.

### Open a page in the default browser

Click **Open in default browser** (the arrow-out-of-a-square icon) in the card’s toolbar to open its current, loaded HTTP(S) page outside Workspace. An edited address must be loaded before you can open it. If the page changes before Workspace can handle the click, check the displayed address and click again. If a stopped or failed navigation leaves the action unavailable, reload the page first.

The default browser gets the full page address, including any query or fragment. It uses its own profile: Workspace does not copy cookies, sign-ins, form data, or other session state. This does not change which cards are shared. Only the user can use this toolbar action; it is not available to pages or to Pi.

### Open a native popup in Workspace

In a focused Browser card, the site can open a popup inside Workspace, whether or not the card is shared. There is no separate permission or click deadline: sites can open a popup after an asynchronous step or start with a blank window and navigate it later. The card displays one popup at a time; a popup cannot open another popup.

The popup opens as a tab inside the Browser card, marked with a square-and-arrow icon. Select the original site's tab to go back without closing the popup; select **Popup** to resume it. Only the selected tab's address is shown. Click **Close popup** to end it. Navigating away from the original page, hiding the whole Browser card, or closing the card also ends the popup.

Switching between the tabs does not change an existing Pi grant. **Stop sharing** revokes only the source grant; it does not close the popup. To share a previously unshared source, select the original site's tab first. The popup is not a Pi target. It shares the workspace profile and can communicate with its opener under normal browser rules. Its address is not saved in the layout or Browser history.

If Workspace cannot display the selected popup promptly, it returns to the source. If Chromium never hands over the popup, close and reopen the Browser card to recover.
The child preserves Chromium’s `window.open`, `target="_blank"`, original POST, redirects, cookies and opener rules. It accepts only HTTP(S) addresses without embedded credentials. An initially blank window stays hidden until it loads an HTTP(S) page. Non-web navigation and permissions are not supported. Downloads use the same save dialog as the source page. This does not bypass providers’ restrictions on embedded sign-in. Failed navigations can still put a full URL in local Electron warnings. Workspace declines TLS client certificates for requests attributed to its Browser views; Electron can select one for an unattributed request. **Browser → Clear browsing data…** also closes open popups.

## MCP Apps in the Workspace

When a tool opens an MCP App, Workspace adds an **MCP Apps** module for that Pi terminal. In a two-column layout, a terminal on the left opens the module in the existing right zone without moving keyboard focus. Later calls add views to the same list, even when they call the same tool. Switch between views without resetting them, or close them individually. Closing the module closes all its views. Views belong to the live Pi process, not the saved layout or chat history.

Subagents also open views on their lead's task screen, even when their terminal tab is detached. Look for **MCP Apps · <subagent name>**. After updating Workspace, run `/reload` in an existing lead Pi before spawning new subagents. Already running subagents keep their original viewer.

The toolbar shows whether the app is loading, waiting for a tool result, or has received a result. Receiving a result does not mean the app has rendered it. If the app is slow to initialize, Workspace shows a notice and keeps it open so it can recover. Once the tool finishes, **Back to Pi** focuses the source terminal (reattaching a detached subagent if needed) without closing the app.

To control which views the desktop shows, add these settings under `app.mcpApps` in the workspace's `.the-workspace/settings.json`:

```json
{
  "version": 1,
  "app": {
    "mcpApps": {
      "ignoredApps": ["datadog/get_datadog_metric"],
      "deferredApps": ["datadog/execute_code"]
    }
  }
}
```

Merge this section into your existing settings. Use exact, case-sensitive `server/tool` names with the original MCP tool name. `ignoredApps` closes the unused view without showing it. `deferredApps` shows the view only after a successful result that does not request closure. If a tool is on both lists, `ignoredApps` wins. Neither setting disables the tool. Use them only for tools that can finish without input from their view.

These are desktop display settings, not Pi extension or adapter settings. The adapter can still create an App session before Workspace decides whether to show it. Changes affect newly discovered views, not views already open.

MCP Apps run in the adapter's sandbox; a view that requests tool access asks for consent inside the module. Sign-in and OAuth are unchanged.

In an embedded MCP App, click **Open link** (or a link that opens a new tab) to open the page in your system’s default browser. Use **⌘+click** on macOS or **Ctrl+click** on Windows and Linux to open it in a Workspace Browser card instead. That card starts unshared: Pi only gets access if you choose **Share with Pi**.

The adapter that supports embedding is not bundled with the app. Use the [Pi extension installer](#install-pi-extensions), or install the fork directly with `pi install git:github.com/diodac/pi-mcp-adapter@workspace/mcp-apps`. Use only one adapter installation at a time. Outside The Workspace, the fork still uses the standard viewer.

Reload Pi (`/reload`) after launching the updated Workspace build. Leave `openUi` enabled for each server whose views you want to use. To revert, restore the npm package entry in place of the local path.

## Agent alerts

Ask Pi to use `workspace_notify` during a long-running job, for example: “Watch the rollout. Send a `warning` if it stalls and a `critical` alert if errors rise enough to consider a rollback.” The tool takes `title`, `message`, optional `level` (default `info`), and an optional `key` for repeated reports about the same issue. It does not wait for a response. Use short summaries without secrets or raw logs.

- **`info`** adds an unread entry without a banner, sound, or system notification.
- **`warning`** also shows a banner in the active window, or a silent system notification in the background.
- **`critical`** also requests a longer sound. System delivery and the sound of background notifications depend on OS settings.

The bell opens a menu without moving the current view. The badge counts unread entries at every level. The bell uses the highest unread level: neutral for `info`, amber for `warning`, red for `critical`. With no unread alerts, it returns to its default outline. Amber and red banners stay visible until dismissed or opened.

A repeated key in the same terminal updates one entry. The report count includes the original report and later updates, including escalations. Raising the level makes the entry unread again and can notify again. Click an entry, **Go to source**, or the system notification to reveal the originating Pi terminal, reattaching it if necessary. If the terminal ended, Workspace opens its task when available and does not restart that Pi.

Start a new Pi terminal to get the tool after updating Workspace; `/reload` alone cannot add it to a process launched by an older build. The app must be running with the source workspace selected. Reading an alert does not remove it. The list keeps up to 100 entries for the active workspace; the oldest drops out when the list fills. Restarting the app or switching workspaces clears the list. Slack is not used.

## Restart the app from Pi

Ask Pi to restart The Workspace from either `npm start` or `npm run dev`. The `app_restart` tool asks for confirmation after Pi finishes responding; it does not stop Pi or Shell sessions. In dev it replaces Electron without restarting the Vite server. In a built app, run `bash tools/run-with-node.sh npm run build` first if you changed the app. The tool does not build, commit, or publish anything.

If you are switching from an older dev launcher, stop it and start `npm run dev` once with the updated checkout. Run `/reload` in an existing Pi terminal to load the restart tool.

Only Electron restarts. Pi and Shell keep running in Herdr. If a task or general tab was selected, the app returns to it and reconnects to its terminals. The tool is not available in `npm run dev`.
