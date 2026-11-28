# Close a task

This procedure manages local task files and Git worktrees. It does not change any
external issue, pull request or deployment.

## Resolve the task and scope

Use the attached briefing or task `AGENTS.md`, then an explicit ID or path, then
the innermost task containing the working directory. If ambiguous, list tasks
and ask. Never choose from recent files or open tabs. Name the resolved task and
path before permanent deletion.

Read the briefing and inspect all worktrees, including isolated spaces. Read
current branches from Git, not the briefing. Preserve dirty work and warn about
unpushed commits when an upstream is available. Do not commit, push or merge as
part of cleanup. When a parent has active children, handle them separately.

## Archive or restore

Archival keeps the briefing and other materials, records exact commits and removes
clean linked worktrees. Restoration recreates the recorded commits as detached
worktrees without moving existing branches. For a nested task, restore its parent
first if it is archived. See [archive semantics](commands.md#archive-and-restore).

```sh
node .agents/skills/the-workspace/scripts/task.mjs archive <task> --dry-run --json
node .agents/skills/the-workspace/scripts/task.mjs archive <task> --json
node .agents/skills/the-workspace/scripts/task.mjs restore <task> --json
```

## Permanently remove

Delete only on explicit request. `remove-preview` lists the exact materials,
worktrees, commits and blockers for active or archived tasks. Address blockers
before deletion; never bypass them with raw worktree removal or recursive deletion.

```sh
node .agents/skills/the-workspace/scripts/task.mjs remove-preview <task> --json
node .agents/skills/the-workspace/scripts/task.mjs remove <task> --dry-run
node .agents/skills/the-workspace/scripts/task.mjs remove <task>
```

- Reference clones and user branches stay by default. If the user requests local
  merged-branch cleanup, use `--delete-merged-branch`. A branch Git refuses to
  delete stays in place. Do not force-delete or delete remote branches without
  separate explicit authorization.
- When updating the VS Code folder list in the current session would reload the
  editor, use `--defer-vscode`. Finish registration cleanup with
  `vscode remove <task>` when reloading is acceptable. See [optional integrations](commands.md#optional-integrations-and-briefing-repair).
- If the shell blocks filesystem operations, report the failure and any partial
  cleanup. Use the supported execution context with permission before retrying;
  do not bypass safeguards.

Report which materials and branches were removed or retained, and any blockers.
