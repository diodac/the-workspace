# The Workspace

Electron and React app for file-based The Workspace tasks. The first tab is a dashboard that opens task screens. New active task screens start Pi in the task directory through herdr-core. Split a zone and add a briefing to see both side by side.

From this checkout:

```sh
npm ci
npm run dev
```

Choose **Open Workspace** and select a trusted root folder. The app runs that folder’s `task.mjs` through its Node wrapper to read the catalog and briefings. Select a task card from the dashboard to open or activate its tab. Split a zone and choose **Add Briefing**, **Open Pi terminal**, or **Open Shell**. **Close zone** only detaches the view. **End session** stops the process after confirmation. Reopening a terminal for the same task reconnects to its live session, even after restarting the app with the same profile. On startup, the dashboard shows activity and pending questions for recovered Pi sessions without reopening task tabs or restoring their layout. The app does not take over sessions started outside it.

Install `hc` (herdr-core) and `pi` for terminal features. The app uses `hc connect` to attach, and does not bypass Pi's own project trust prompt. `WORKSPACE_HC_BIN` and `WORKSPACE_PI_BIN` can point to explicit executables.

- `src/client`: React renderer, task screens, and generic layout.
- `src/electron`: desktop host, preload, and IPC wiring.
- `src/backend`: Electron-independent backend and in-process message bus.
- `src/shared`: contract used by both sides.

Run `npm test` for backend tests and `npm run test:electron` for the production build and desktop smoke tests. Set `WORKSPACE_TEST_HC_BIN` and `WORKSPACE_TEST_PI_BIN` to the installed executables to also run an isolated herdr-core and offline Pi integration test. Run both commands through the same Node wrapper.
