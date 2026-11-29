# Create The Workspace

This package creates a local The Workspace directory on macOS without cloning the desktop app. Install Git and nvm, then run `nvm install 24.22.0` to select the pinned Node version.

To run the package from a published `.tgz` asset, run:

```sh
npx --yes --package='<asset URL or local .tgz path>' create-the-workspace "$HOME/My Workspace"
```

The destination must be new or empty and its parent must already exist. The installer creates a clean workspace with the task CLI, generic skills and instructions. It does not install the desktop app or copy existing workspaces or credentials. See the generated README for how to create and manage tasks.

If Pi 1.6.1 or newer is installed, use the same `.tgz` to install the Pi extensions from any directory, before or after creating a workspace:

```sh
npx --yes --package='<asset URL or local .tgz path>' install-workspace-pi
```

The default set includes The Workspace fork of the MCP adapter for embedded MCP Apps. Use `--quote-only` for just the quote extension. Existing extensions and package declarations are kept. See the [Pi guide](https://github.com/diodac/the-workspace/blob/main/docs/pi.md#install-pi-extensions) for details.
