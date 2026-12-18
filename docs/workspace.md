# Working in The Workspace

For installation, see the [README](../README.md#set-up-on-macos). For agent tools and terminal features, see the [Pi guide](pi.md).

## Tasks and terminal tabs

Select a task card in **Tasks** to open or activate its tab. New active task tabs start Pi in the task directory through herdr-core. Choose **+** in a zone header to see the modules available on that screen. To view modules side by side instead, split the zone first. Each new Pi or Shell module starts its own process. A subagent module attaches to the existing child instead.

On a connected terminal module, **×** (**End session**) stops the process and closes the module after you confirm. On macOS, **⌘+click** the **×** on the tab or in the zone's overflow list to skip confirmation and stop the process immediately. If the connection is lost, **×** (**Close terminal tab**) removes only the module. **Reconnect** can start a replacement for a regular Pi or Shell module, but never reruns a subagent. To remove a connected module without stopping its process, right-click its tab and choose **Detach Session**. Closing the whole screen tab also leaves its terminal processes running.

Use **+** at the right end of the tab bar to create a named general tab without a task. It starts Pi in the workspace root, and you can add Shell or Files from the zone menu. There is no briefing, tag editor, or Jira toolbar. As on a task tab, each Pi module shows its own status and the general tab shows one icon per distinct status. On screen tabs, idle appears only when there is no other status to show. To change the name, right-click the tab and choose **Rename Tab…** from the native context menu. Closing a general tab removes it from the list without ending its terminal processes.

Right-click a screen tab and choose **Set Tab Color…** to open the Tailwind palette below it. The color adapts to the light or dark theme. Choose **No color** to remove it. Colors are saved with the workspace’s tabs and remembered when you reopen a task.

The app saves each screen’s layout in the local Electron profile: splits, sizes, modules, selected tabs within zones, and the maximized zone. It restores open file, Pi response, and image previews, but does not save review notes. Reopening a task restores its saved layout and reconnects its terminal modules to their original processes if those are still running. On restart, the app restores the window bounds and its maximized or full-screen mode. It restores open tabs, general tab names, their order, and the last selected tab from `.the-workspace/app/open-tabs.json`. If the selected tab is no longer available, the app opens the dashboard. It reconnects terminals for the selected screen; other screens wait until you select them. The dashboard shows activity and pending questions for recovered task Pi sessions. Showing a task’s Pi or subagent terminal clears that turn’s completion indicator in the zone, task tab, and dashboard, even across restarts. Unselected modules and zones hidden by maximization keep their unread completions. The app does not take over sessions started outside it.

## Layouts and navigation

Use **View → Theme** to follow the system appearance or switch to light or dark. **View → Show Performance** toggles the performance monitor in the status bar. Both preferences are saved in the local profile.

- When you open or switch to a task or general tab, the first visible Pi terminal gets keyboard focus. The app does not select hidden module tabs or change the layout.
- The split buttons add a zone to the right or below. Hold **Ctrl** while clicking to add it to the left or above instead. A zone created this way stays open after you close its last module. Use **Close zone** in its empty header to remove it.
- Use **Maximize zone** to fill the screen’s layout area and **Restore layout** to bring back the other modules at their previous sizes. Hidden modules keep their state and terminal connections.
- Right-click any module tab and choose **Rename Tab…** to change its label without restarting the module. Choose **Use default name** in the same dialog to undo a rename. Names are saved with the screen layout. Live MCP Apps are not restored.
- Drag a module by its tab into another zone. Drop it on an occupied zone to group the modules into tabs, or on an empty zone to move it there. The source zone stays in place, even if it becomes empty. Moving and switching tabs preserves their state.
- When some tabs do not fit in a zone, **+N** shows how many are partly or fully out of view. Click it to see all tabs in that zone and switch directly to one.
- Drag split dividers to resize zones. Drag screen tabs in the row below the title bar to reorder them. The dashboard stays first. Zone actions stay on the right and appear when you hover over the header or focus a control. Pin a task from its dashboard card to keep it at the top in this workspace and profile.

## Files, Git, and review

Choose **Journal** in a task zone to read its event history alongside **Briefing**. The journal opens only on request or when restoring a saved layout. Older tasks may still have a **Session log** in the briefing. Opening Journal never moves or edits it. See [Journal commands](../.agents/skills/the-workspace/references/task-briefing.md#journal) to add an entry or migrate history.

The dashboard and open task documents refresh when active tasks, briefings or journals change on disk, including nested tasks. The app does not watch the archive or scan worktrees for changes.

Choose **Git changes** in an active task to inspect its checkouts and those of any active nested tasks, including `worktrees/<space>/<repo>` in each task. The checkout selector shows paths relative to the open task (for example, `tasks/<child>/<repo>`), so checkouts with the same name stay separate. Select a staged, unstaged, or untracked file to see its local patch; use **Refresh** after editing. The tree and formatted patch run in a sandboxed frame with local assets, no network access and no desktop bridge; **Text view** switches back to the plain list and raw patch. In either view, select patch text to comment in the task’s review notes or add just the quote to a Pi draft. The note identifies the checkout, path, staged or working-tree change, and old/new file lines (patch lines for headers). Selecting text never sends it to Pi. This view does not stage, discard, or commit anything.

Use **Files** for a read-only preview. It starts in the task directory on a task tab, or at the workspace root on the dashboard and on general tabs. Markdown opens rendered; **Source** and other text files open in Monaco. The selected file reloads when it changes on disk, except for files in the archive. Use **Refresh files** to reload the directory list after changes made outside the app. Symlinks, Git metadata, binary files, and files over 512 KiB are excluded from preview.

Right-click a file in **Files** and choose **Open in Default App** to open it with the system file association, even for PDFs and files too large to preview. Only open trusted files. Symbolic links, executable files and common launchers are excluded.

Select an `.html` or `.htm` file in **Files** and click **Open in Browser** to render it in a separate tab. This works for HTML documents up to 16 MiB, even when the source exceeds the 512 KiB preview limit. Reopening the same file selects its existing tab. The local preview is offline: it loads inline styles and supported CSS, image and font files in the document’s folder or its subfolders, but no JavaScript, network requests or links to other pages. It is not shareable with Pi and is not restored when Workspace restarts. Use **Reload local HTML** to read an updated file from disk.

To copy files into the current folder, drag one or more files from Finder or your system file manager onto the directory list in **Files**. The original files stay in place, existing names are skipped rather than overwritten, and the list refreshes when copying finishes. Folder and symlink drops are skipped; binary files can be copied even though they cannot be previewed.

Right-click a file and choose **Attach to Pi draft**. If the task or General tab has several live Pi conversations, choose the destination from the submenu. The action appends to the existing draft and never submits it. PNG, JPEG, GIF, and WebP files become image markers; keep a marker in the draft to send its image, or delete it to leave the image out. You can attach up to four images, 8 MiB each and 16 MiB total. Other files are inserted as local paths, not as file contents. Reload or reopen an existing Pi after updating The Workspace; unsent image markers must be reattached after a Pi reload.

Use **Find in file** (or **⌘F** on macOS, **Ctrl+F** elsewhere, with focus in **Files**) to highlight case-insensitive matches in the current preview. Markdown searches the rendered text, not the content of diagram images; **Source** and other text files search the text shown in Monaco. **Enter** and **Shift+Enter** cycle through matches; **Esc** closes the search.

Choose **Recent previews** at the right of an image, Pi response, or file preview toolbar to reopen any of those three types from one list. Each screen keeps up to 12 recent entries in the local profile. On the dashboard, the list contains only files. Images and Pi answers are saved as snapshots; files reopen from disk by path. Closing a preview tab does not remove it from the list.

Briefings, Markdown files, and Pi responses use the same Markdown preview. Set `app.markdownTextWidthCh` in `.the-workspace/settings.json` for the text column (default `80`, valid range `20`–`300`). Tables and Mermaid diagrams use the pane width and scroll horizontally on their own. Click a table header to sort its rendered rows without changing the Markdown.

Review is opt-in per view. Select text or click a Markdown block, or select a code range in Monaco. The selection menu offers **Comment on selection** and **Add selection to Pi draft**. The latter adds the quote at the end of the draft, focuses the existing Pi view if one is open, and leaves the cursor on a new line without submitting anything. Single quotes and review batches use Pi's `[Text note]` header and `{ source, quote }` JSON, with any comment as plain text below it. The review panel opens beside the preview and collects notes from different views of the same open task until the tab is closed. Notes keep their original quote when the source changes. **Add review to Pi draft** inserts the batch without submitting it. Both actions ask you to choose a Pi tab before writing to its draft. Each choice shows the tab title and a short identifier; hover or focus it to highlight that tab. There is no fallback to the last focused or a detached Pi.

## Canvas

Choose **Canvas** in an active task, then pick a document or use **New canvas** to create one, optionally starting with an example. Canvas files can live directly in the task directory or anywhere under its `artefacts/` folder. The picker shows task-relative paths, so `architecture.canvas.json` and `artefacts/design/architecture.canvas.json` are separate documents. To create the latter, enter `artefacts/design/architecture` in the name field; missing folders are created as needed. Use 1–80 lowercase ASCII letters, digits, hyphens or underscores for the filename before `.canvas.json`, starting with a letter or digit. Absolute paths, parent traversal and symlinks are not supported. Creating a document never replaces an existing file.

If the document is already open as JSON in **Files**, click **Open in Canvas** in the preview toolbar. This opens the exact document in its task, or selects its existing Canvas tab without resetting the viewport.

To compare two documents, split the zone, add another Canvas and choose a different document there. Each module remembers its selected file when the task layout is restored. If a selected file disappears, the module keeps the selection and waits for that file to return or for you to choose another.

Card positions are saved to the selected document automatically when you release a drag, move a selection with the arrow keys, or choose **Auto-layout**. To fit all cards in the view, click **Fit diagram** below the zoom buttons in the lower-left corner, or press **0** while the diagram has focus. Opening a document, selecting cards, and changing pan or zoom don't write to disk. Pi can edit the same file with the [Canvas CLI](../prototypes/canvas/README.md).

To add a clickable link to a card, set its `url` in **Edit details → Additional properties (JSON)**. The link appears on its own line below any card labels and shows the full address on hover. Long card titles use only the complete lines that fit above the labels and link, ending in an ellipsis when truncated. GitHub pull requests show the GitHub mark and `#number`; Jira Cloud issue links show the Jira mark and issue key. A regular click opens the link in your default browser.

Pi in a task can use `workspace_canvas` with the exact task-relative path from `list`, e.g. `architecture.canvas.json` or `artefacts/design/architecture.canvas.json`. No app checkout or CLI is needed. The calling Pi terminal's task determines the scope; General tabs cannot access task Canvas files. On Pi with `tool_search` (verified on 1.10), the Canvas tools load when needed, not at the start of every conversation. Older Pi versions or sessions without `tool_search` expose them directly.

| Action | Use |
| --- | --- |
| `list` | List saved documents by task-relative path, including subfolders under `artefacts/`. |
| `read` | The default `view: "layout"` returns the revision, card IDs, shortened titles, positions, effective sizes and relation IDs/endpoints. Use `view: "full"` for native data (including descriptions, labels, URLs and styles); give `nodeIds` to read only specific cards, without relations. In the full view, `size` overrides `defaultCardSize` and `layout` holds positions by ID. To page, pass `nextOffset` back as `offset` with the same revision, view and selection. A page may abbreviate an oversized item; the file retains the full content. |
| `create` / `edit` | Apply an ordered list of up to 256 operations in one transaction. Create never replaces a file; edit requires the exact `revision` from read, including the quotes. Both return `revision` and `aliases`. On a conflict, read again and reconcile before retrying. |
| `check` | Measure the saved diagram in the hidden renderer. Reports card IDs for overlap and clipped titles/labels, and edge and card IDs for caption collisions. No auto-layout, tab switch or save. An optional `revision` pins the check to a specific saved version. |
| `open` | Show the file in the task’s native Canvas module. Set `fit: true` only if explicitly asked to fit. Reopening an existing module without `fit` preserves its viewport. |

For example, create two positioned cards and an edge in one call:

```json
{
  "action": "create", "file": "architecture.canvas.json",
  "operations": [
    { "kind": "add-node", "alias": "web", "title": "Web", "x": 0, "y": 0, "width": 220, "labels": ["Frontend"] },
    { "kind": "add-node", "alias": "api", "title": "API", "x": 360, "y": 0, "url": "https://example.com/" },
    { "kind": "add-edge", "alias": "request", "from": "$web", "to": "$api", "label": "CALLS" }
  ]
}
```

Use `update-node`, `update-edge`, `delete-node` and `delete-edge` with an `id` from `read` or a `$alias` from an earlier add in the same transaction. Updates leave omitted fields unchanged. Use empty strings to clear `description` or `url`, `labels: []` to clear card labels, or `style: {}` to restore default styling. Deleting a card also deletes its incident edges. Writes never open the Canvas or rearrange other cards.

`workspace_canvas_screenshot` takes the same task-relative path in `file` and returns a PNG of the saved diagram from the same hidden renderer. Pass `nodeIds` to frame specific cards (with a margin), `region: { x, y, width, height }` in Canvas coordinates to crop, or neither to capture the whole diagram. Unsaved moves are not included. Run `/reload` in an existing Workspace Pi terminal after the updated app is running to load its new tools.

To arrange only part of a diagram, select at least two cards with **Shift+drag** or **⌘/Ctrl+click** and click **Auto-layout**. Changing the Auto-layout direction also respects the selection. Only selected cards move, and only connections between them determine their placement. Clear the selection to arrange the whole diagram again.

Use **Straight** or **Orthogonal** to change how connections are drawn without moving cards, saving the file, or changing the view. Orthogonal connections follow the selected horizontal or vertical direction and place captions near the destination arrows. The app remembers the connection style for each canvas in your local profile, including after a restart. It is separate from **Auto-layout**, which arranges and saves the cards.

A clean canvas loads disk edits automatically. During a drag, disk edits don't interrupt the gesture. Autosave merges independent moves with the latest diagram without changing pan or zoom or running auto-layout. If a card you moved was deleted or moved to a different position on disk, the conflicting batch isn't saved and your draft stays visible. If autosave fails, **Retry autosave** checks the latest file again; **Refresh from disk** can discard the draft after confirmation. Switching documents or closing the module or task tab doesn't cancel completed moves or discard a failed draft while the app remains open. Saves, disk updates and drafts belong to the selected document, not the zone.

## Workspace settings

New workspaces come with an editable `.the-workspace/settings.json`. If you open an existing workspace without that file, the app uses the built-in defaults without writing anything to disk. Local values override defaults. To replace the built-in tag styles, set `tagSettings` (or the older `tagColors` key); use an empty array to turn them off.

## Workspace status

- In the **Notifications** menu, toggle **System Notification on Turn Completion** and **Sound on Turn Completion** independently. Both are on by default and saved in the local app profile. They apply to Pi agents in task and general tabs. With both on, the OS controls notification delivery and sound; with only sound on, Workspace plays it without showing a notification. These settings do not affect agent alerts, Inbox, or pending questions.
- The bottom bar counts attached and detached Pi sessions observed in the current workspace, even when the performance monitor is hidden. Click **Pi sessions** to see detached sessions, their state, and resident memory (RSS) where available. Hidden but still connected terminal views count as attached.
- The bottom bar also shows repository synchronization and performance. The app fetches `origin` on workspace open and once an hour; it only fast-forwards clean reference checkouts in `repos/` that track the default branch. It never advances task worktrees.

## Inbox

Move the pointer to the left edge below the tab bar to peek at the workspace Inbox over the current tab. Click **Pin Inbox** on the left of the title bar to dock it beside the tab bar and the current view. Click again to return to edge reveal without shifting the tabs. Drag the panel’s right edge to resize it in either mode, or focus the divider and use the left and right arrows. The app remembers the width and whether the panel is pinned for each workspace. Inbox lives only in this sidebar and shows cases across the workspace, regardless of the active tab. The title-bar badge counts new cases that appeared while the Inbox was hidden. It clears after three consecutive seconds with the Inbox visible, or as soon as you click inside it. A brief peek leaves the badge unchanged.

- **Open in Pi** goes to the exact agent or subagent waiting for an answer. Opening the terminal does not clear the question. Answer it in Pi or mark the Inbox case done; Done does not answer the question.
- A main Pi agent’s completed turn adds or replaces one case per saved conversation. The card title uses up to eight full words from your message; the note shows the task title when there is one. The title links to the original Pi conversation, which resumes if it is not open. Opening the link does not clear the case. **Done** or sending another message removes it from the active list. A completed turn does not add a case if that conversation is visible in the focused Workspace window. Switching away afterward does not create a case retroactively. Inbox does not copy agent answers. Existing Pi terminals with Inbox enabled can pick up this behavior through `/reload`.
- **Add** saves a reminder or a link to follow up on. From a task tab, you can link the case to that task. Add or change its optional note in **Add** or **Edit**. The note appears below the title in smaller text and brightens when you hover over the card or focus an action. There’s no live sync with Slack or GitHub.
- Ask Pi to put a follow-up in Inbox, for example: “Add ‘Check the rollout’ to my Inbox with a note to compare with Tuesday’s baseline.” `workspace_inbox_add` takes a title, optional note, HTTP(S) link and deadline (ISO 8601 with a UTC offset). The app links the case to the calling session’s task, if it has one. This requires the app to be running with the session’s workspace open. Use `/reload` in an existing Pi that already has `workspace_notify` to load the updated extension.
- **Pin to Now** keeps a case above the active queue so new and urgent cases do not displace it. Set the limit in **Settings → Inbox → Now limit** (default: 1; 0 turns it off). If Now is full, the pin action is hidden on other cases until you unpin one or raise the limit. Lowering the limit keeps the earliest pins; the rest return to the queue. Snoozing, completing or moving a case to the end unpins it.
- New cases move to the front, as do active cases when they cross the one-hour, five-minute or overdue deadline threshold. The deadline tag explains the urgency. **Move to end** puts a case at the bottom until it crosses another threshold or returns from a snooze.
- **Snooze** hides a case until the chosen time. **Done** completes a case in Inbox without updating its source. Use **Undo**, **Wake now**, or **Reopen** to reverse a manual status change. In **Done**, **Delete** replaces the case with an **Undo** button for five seconds. If you don’t undo, the case is permanently removed from Inbox without changing its source.

Cases, decisions and Pi conversation metadata are kept in the local application profile, separately for each workspace. Pi stores the original conversation. The app restores Pi questions from the session provider and does not store their text.

## Internal links

Use `[Open task: example](workspace://task/example)` in a Pi answer or rendered Markdown. Use the task ID, including for nested tasks. A click opens or selects its tab in the current workspace without resetting its layout or sessions. If the task is not yet in the catalog, the app refreshes it before reporting that the task is missing.

**Open in Workspace** uses `workspace://pi/response/<sessionId>/<entryId>` and still opens the preview beside the originating Pi terminal. It is not a shareable link to a conversation. After updating the app, run `/reload` in existing Pi terminals to regenerate those links; the old scheme is no longer supported. The `workspace://` scheme is handled only inside the app, not registered with the OS.

A terminal hyperlink to a `.canvas.tsx` directly under `~/.cursor/projects/<project>/canvases/` opens a separate **Canvas** tab beside the conversation. Absolute paths, local `file:` URLs and Cursor/VS Code `://file/` URLs without a query or fragment are supported. This is a live local preview, not the task's `.canvas.json` or an editor for the source. It doesn't load remote data, follow links, write Canvas state to Cursor, or restore the artifact when Workspace restarts. On macOS the preview uses the matching runtime from Cursor 3.32.10 in `/Applications/Cursor.app`; Workspace reports an error instead of opening the source if the runtime or artifact is unavailable.

## Sync Jira status tags

Jira Cloud sync is opt-in. While the app is running, it checks Jira when you open a workspace and every five minutes after a check finishes. It finds active tasks (including nested tasks) by their primary Jira `/browse/KEY` link, not by epic or initiative. The app replaces only `status:` tags with the current Jira status, such as `status:In Review`. It skips unlinked and archived tasks, and leaves tags unchanged when it cannot get a status. Open **Jira** next to **Repos** in the status bar to see checked issues, updated tasks, errors, the last successful sync, and the next check. Use **Refresh now** to run an extra check. It does not need Pi and never writes to Jira.

1. Create an [Atlassian API token](https://support.atlassian.com/atlassian-account/docs/manage-api-tokens-for-your-atlassian-account/) for an account that can browse the linked issues. Choose a token with the `read:jira-work` scope.
2. On macOS, choose **Settings…** from the application menu or press **⌘,**. Under **Integrations / Jira Cloud**, enter your site URL, account email and token. For a scoped token, the app looks up the Cloud ID from the site URL. If you created a token without scopes, select **Without scopes**. Only task links on the configured site are synced.
3. Choose **Save Jira settings** to start syncing without an app restart. Use **Disconnect Jira** to remove the saved credentials and stop future checks; existing task tags stay as they are.

The app stores encrypted credentials in its Electron profile. Electron keeps the encryption key in macOS Keychain; the form never reads the saved token back. Saving fails if Keychain protection is unavailable. The previous plaintext `jira-sync.json` is no longer read or imported. If you created one, revoke that token in Atlassian, delete the old file and enter a new token in Settings.
