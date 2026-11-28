# The Workspace

This directory is a local workspace. Application code lives in a separate checkout.

- `tasks/` holds active tasks, briefings, and their Git worktrees.
- `repos/` holds reference clones you add yourself.
- `.agents/skills/` contains portable instructions and the task CLI.
- `.the-workspace/settings.json` holds editable display defaults. Local app state and archived tasks also live under `.the-workspace/`.

Open this directory with **File → Open Workspace…** in the desktop app. You can also work without the app. From this directory, create a task and list the catalog:

```sh
bash tools/run-with-node.sh node .agents/skills/the-workspace/scripts/task.mjs create first-task \
  --title 'First task' --goal 'Write down the next step.'
bash tools/run-with-node.sh node .agents/skills/the-workspace/scripts/task.mjs list --json
```

For worktrees and lifecycle operations, see the [CLI reference](.agents/skills/the-workspace/references/commands.md). The default `.gitignore` excludes tasks, checkouts, and local state if you decide to version this directory. Keep credentials in your local configuration, outside the application checkout.
