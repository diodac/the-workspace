# The Workspace

> This app is controlled AI slop that helps me stay organized at work. I’m building it only for myself, and I don’t expect anyone else to ever want to use it.

The Workspace helps you switch between coding tasks without losing context. It brings each task’s briefing, Git worktrees, and Pi or shell sessions into one place. Briefings stay on disk, and Herdr Core lets terminals keep running after you close the macOS app.

## Set up on macOS

Install Git, [nvm](https://github.com/nvm-sh/nvm), and [Herdr Core (`hc`)](https://github.com/herdrdev/herdr-core#install). Install Pi separately if you want to use Pi terminals.

```sh
git clone https://github.com/diodac/the-workspace.git
cd the-workspace
nvm install
npm ci
npm run workspace:init -- "$HOME/My Workspace"
npm run package:mac
open "out/macos/The Workspace-darwin-$(node -p process.arch)/The Workspace.app"
```

In the app, choose **File → Open Workspace…**. If you already have a workspace, skip `workspace:init` and select that folder. For a new workspace, choose a new or empty folder outside the app checkout.

## Create a workspace without cloning the app

If a [GitHub release](https://github.com/diodac/the-workspace/releases) has an installer `.tgz`, use its download URL:

```sh
nvm install 24.22.0
npx --yes --package='<installer .tgz URL>' create-the-workspace "$HOME/My Workspace"
```

This installs the task CLI and template, not the desktop app. It does not require Herdr Core or Pi.

## Documentation

- [Workspace guide](docs/workspace.md) — tasks, files, Git, Inbox, Jira, and [Canvas](docs/workspace.md#canvas).
- [Pi guide](docs/pi.md) — [extension installer](docs/pi.md#install-pi-extensions), terminals, previews, delegation, Browser, and MCP Apps.
- [Development](docs/development.md) — local development, tests, and installer packaging.
