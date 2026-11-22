# The Workspace

Electron and React app for file-based The Workspace tasks. The first tab is a dashboard that opens task screens. New active task screens start Pi in the task directory through herdr-core. Split a zone and add a briefing to see both side by side.

From this checkout:

```sh
npm ci
npm run dev
```

Choose **Open Workspace** and select a trusted root folder. The app runs that folder’s `task.mjs` through its Node wrapper to read the catalog and briefings. Select a task card from the dashboard to open or activate its tab. Split a zone and choose **Add Briefing**, **Open Pi terminal**, or **Open Shell**. **Close zone** only detaches the view. **End session** stops the process after confirmation. Reopening a terminal for the same task reconnects to its live session, even after restarting the app with the same profile. On startup, the dashboard shows activity and pending questions for recovered Pi sessions. Open task tabs and their order are restored from `.the-workspace/app/open-tabs.json`; selecting a task opens its default zone without restoring its previous layout. The app does not take over sessions started outside it.

- Use **Browse files** in an empty zone for a read-only preview. It starts in the task directory and can browse the selected workspace. Markdown opens rendered; **Source** and other text files open in Monaco. Symlinks, Git metadata, binary files, and files over 512 KiB are excluded from preview.
- Drag split dividers to resize zones, and drag task tabs to reorder them. The dashboard stays first. Zone actions appear when you hover over the header or focus a control. Pin a task from its dashboard card to keep it at the top in this workspace and profile.
- Dashboard tag styles come from `.the-workspace/settings.json`, using legacy `tagSettings` or the older `tagColors` key. Pi turn completions send a native notification with sound when allowed by the OS. Opening the task marks its attention indicators as seen for the current app session without resolving any question in Pi.
- The bottom bar shows repository synchronization and performance. The app fetches `origin` on workspace open and once an hour; it only fast-forwards clean reference checkouts in `repos/` that track the default branch. It never advances task worktrees.

Install `hc` (herdr-core) and `pi` for terminal features. The app uses `hc connect` to attach, and does not bypass Pi's own project trust prompt. `WORKSPACE_HC_BIN` and `WORKSPACE_PI_BIN` can point to explicit executables.

- `src/client`: React renderer, task screens, and generic layout.
- `src/electron`: desktop host, preload, and IPC wiring.
- `src/backend`: Electron-independent backend and in-process message bus.
- `src/shared`: contract used by both sides.

Run `npm test` for backend tests and `npm run test:electron` for the production build and desktop smoke tests. The smoke tests use hidden windows and capture native notifications instead of showing or playing them. Set `WORKSPACE_TEST_HC_BIN` and `WORKSPACE_TEST_PI_BIN` to the installed executables to also run an isolated herdr-core and offline Pi integration test. Run both commands through the same Node wrapper.
