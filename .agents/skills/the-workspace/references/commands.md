# Task helper contract

Invoke from the workspace root:

```sh
bash tools/run-with-node.sh node .agents/skills/the-workspace/scripts/task.mjs <command>
```

The helper package pins Node in `scripts/.nvmrc`. Dependencies are installed with
`npm ci` from `scripts/` through the workspace Node wrapper. The skill package owns its dependencies, including YAML parsing.

## Task operations

- `new <task> --same-group-as <source-task> --title <text> --goal <text>`
  creates a new briefing-only task in the source task's resolved group. The ID,
  source, title and meaningful Goal are required. Optional `--parent <task-id>`
  sets an explicit parent, and repeatable `--reference <text>` adds a source link
  or Markdown link to References. `--dry-run` performs the same input validation
  without writes. `--json` returns `ok`, `task`, `taskDir`, `indexPath`,
  `briefingPath`, `sameGroupAs`, `title`, `goal`, `metadata`, `resolvedGroup`,
  `parent`, `references`, `dryRun` and `created`. Errors exit nonzero and are
  reported on stderr. Existing paths, including empty directories and dangling
  symlinks, are conflicts. No automatic suffix or overwrite is allowed.
- `create <task> --goal <text> [--title <text>] [--repo <path> ...]`
  creates task instructions and a briefing. The Goal is required when creating a briefing.
  Existing files are preserved. With
  repositories, an existing task routes to `add`.
- `create <child> --under <parent> --goal <text> [--title <text>] [--dry-run] [--json]`
  creates a nested briefing-only task under `<parent>/tasks/<child>/`. Attach
  repositories separately. The same ID cannot exist elsewhere or in the archive.
- `add <task> --repo <path> ... [--branch <name>] [--from <ref>]`
  attaches the first or further repositories. Repository paths are relative to
  `repos/` (for example, `services/publisher`). The task slug is the
  initial branch default. Existing repositories keep their branches.
- `archive <task> [--dry-run] [--json] [--defer-vscode]` records repository
  snapshots, removes clean linked worktrees and moves materials to the archive.
- `restore <task> [--dry-run] [--json]` returns materials to `tasks/` and recreates
  the recorded commits as detached worktrees.
- `remove-preview <task> --json` returns the exact directory, worktree commits,
  material paths, blockers and a fingerprint for permanent deletion.
- `remove <task> [--delete-merged-branch] [--defer-vscode]`
  checks all worktrees before removing any, then removes the task directory.
  Dirty, locked, invalid or uninspectable worktrees stop removal. Standalone Git
  repositories are not silently treated as disposable linked worktrees.
- `journal add <task> '<event>' [--dry-run] [--json]` appends one dated line to the active task's journal without editing its briefing.
- `journal migrate <task> [--dry-run] [--json]` moves a legacy Session log to the journal before newer entries. No section means no change. See [Journal](task-briefing.md#journal).
- `doctor [<task> ...] [--briefing-only] [--json]` never repairs files.
  JSON includes `ok`, `failCount`, `warnCount`, and `tasks` with findings.
  `--briefing-only` checks briefing content without reading Git, verifying attachments,
  checking parent relationships across tasks, or requiring `AGENTS.md`.
  Exit status is nonzero on errors, not on warnings.
- `tags <task> [--add-tag <tag> ...] [--remove-tag <tag> ...] [--json]`
  reads tags or applies incremental changes to the latest front-matter. Additions
  follow removals, so adding and removing the same tag leaves it present.
  Duplicate additions and absent removals are idempotent. Other options,
  including `--dry-run`, are rejected. JSON returns the updated task detail.
  The shared API is `updateTaskTags(task, { add, remove }, { tasksDir })` in
  `scripts/lib/catalog.js`. Briefings must have YAML front-matter.
- `list --json` returns active `{ tasksDir, tasks }`; `--archived` selects archived
  tasks and `--all` includes both locations; `show <task> --json` returns the task
  plus original `content` and Markdown `markdown` body. Reads do not modify files.

`new` copies literal groups or the referenced scalar field. `$epic` also copies
`epic_title`. References to task-specific fields such as `parent`, `jira`,
`branch`, `based_on` or `pr_base` are saved as a `$group_value` snapshot, preserving
group identity without attaching those facts to the new task. Group copying is a
one-time operation; later edits to the source do not change the new task.
Parent assignment is explicit and requires a readable parent chain without
cycles. `new` rejects repository, branch and runtime options; use `add` later.
Its programmatic entry point is `createGroupedTask(specification)` in
`scripts/lib/new.js`; it returns the result without printing to stdout. On a
write or doctor failure it removes its own partial files and reports any retained
directory rather than deleting concurrent material.

The creation module also accepts `groupName` instead of `sameGroupAs` to create
the first task in a named group. The two options are mutually exclusive. The
`NAMED_GROUP_TASK_API_VERSION: 1` export identifies this API.

The creation module exports `GROUPED_TASK_API_VERSION: 1`. Application callers
pass explicit `tasksDir` and `workspaceRoot` to target the selected workspace
without changing process environment. Optional `expectedGroup` must match the
source task's resolved group ID; a mismatch fails before writes. Instruction
links, parent validation and doctor use those same locations. CLI defaults remain
the current helper workspace and its configured task directory.

`create` and `add` accept `--dry-run` and `--use-existing-branch`.
Removal accepts `--dry-run`, including its cleanliness
checks. Preserve dry-run and rollback semantics; do not replace failures with raw
recursive deletion. Failed operations report retained worktrees or branches.

## Isolated worktrees

`space-create <task> --space <id> [--parent-space <id>]` creates a workspace
under `tasks/<task>/worktrees/<id>/`. Its immutable parent is a workspace ID,
or the task's main space when omitted. Repeating the same request returns the
existing workspace; changing its parent is rejected. A normal task has no added
workspace directories until one is requested.

`space-add <task> --space <id> --repo <path> [--from <ref>]` attaches one
repository. It uses the nearest ancestor's worktree, falling back to the task's
main worktree; if the latter is missing, the normal `add` operation creates it
first. `--from` is used only for that first task worktree and follows the base
selection rules below. By default the source must have no tracked or untracked changes. The shared API accepts `allowDirtyHead: true` to explicitly use the recorded HEAD despite such changes; they are not copied. Its `sourceDirty` result is a point-in-time observation, and `commit` is the original snapshot even on reuse. Configured artifacts may still be copied or linked. The CLI retains the clean-source default.
The new checkout uses its own branch `workspace/<task>/<space-id>`. If setup
fails after creation, the worktree is retained and a retry completes setup.
The shared API is in `scripts/lib/conversation-workspaces.js`. Space IDs are
chosen by the caller and do not imply a client session. Mutating space and task
lifecycle operations share a per-task lock.
Archive, restore, removal and doctor include nested worktrees. Restore preserves
exact commits using detached HEAD, as for task-level worktrees.

## Incremental catalog API

Applications can create one `createTaskCatalog({ tasksDir })` per workspace
connection from `scripts/lib/catalog.js`. Its `listTasks()` and `readTask(id)`
cache briefing metadata without inspecting Git. `readTask(id)` reads its briefing
on demand. After filesystem
changes call `invalidate({ taskIds: ['id'], rescan: false })`; use `rescan: true`
for directory additions, removals or replacements. `invalidate()` forces a full
metadata refresh. Concurrent reads share pending work and drain invalidations
before returning. Each record has a `briefingVersion` that changes with its
content or read error. Relationships are resolved from the cached records.

Use the cache's `updateTaskTags(id, edits)` for incremental tag writes and
`readWorkingCopies(id)` only when repository details are requested. The existing
uncached `readTask` still validates paths on each call; pass
`includeRepositories: false` when the caller does not need Git information.
Pass `includeRelations: false` when the caller only needs one task and does not
need its resolved relations; this avoids scanning other briefings.

## Archive and restore

Task archives live at `.the-workspace/archive/tasks/<task>/`. The ID remains
reserved across active tasks and archives. Briefings and other materials keep
their contents. The archive contains `.task-archive.json` with version `1`, task
ID, `archivedAt` and `repositories`. Each repository snapshot has its directory
name, path relative to `repos/`, full commit hash, branch or null, and retention
ref. The location determines whether a task is archived; there is no second
archive flag in its briefing.

Archive validates all linked worktrees before changing any. Dirty, untracked,
locked, uninspectable or standalone repositories stop the operation. The source
must be under the selected workspace's `repos/`. Private refs under
`refs/the-workspace/archive/<task>/<repository-directory>` retain the commits
even after a user branch is removed. Ignored build output and dependencies
inside worktrees are discarded when their clean checkouts are removed.

After recording snapshots and pins, archive removes worktrees through Git and
moves the remaining task directory. A failed move recreates removed worktrees
at their recorded commits. If rollback also fails, the error names retained
recovery material. Never bypass a failure with recursive deletion.

Restore validates every source commit and path before moving materials back.
It uses detached HEAD to reproduce the exact commit without moving or replacing
existing branches. The saved branch name remains available in the returned
repository snapshots. User branches and remote branches are never deleted.
Restored worktrees retain their commits, so archive pins can be removed.
Editor registration and starting environments remain separate explicit steps.

Programmatic entry points are `archiveTask` / `restoreTask` in
`scripts/lib/archive.js`. Both accept `{ task, tasksDir, workspaceRoot, reposDir,
dryRun }`. `inspectTaskRemoval` in `scripts/lib/task-lifecycle.js` returns a
read-only removal plan. `removeTaskSpace` also accepts the explicit paths and
`expectedFingerprint` to reject a changed scope. Only private archive refs at
the recorded commits are cleaned on permanent archive removal; user branches
remain unless separately requested.

The catalog accepts `includeArchived: true` for lists and metadata caches;
`readTask` resolves active and archived tasks. Records include `archived`,
`archivedAt`, `archiveRepositories` and the archived materials path. Relations
resolve across both locations; archiving or deleting a task never cascades to
its children. Broken archives remain visible with an error. Task IDs do not
change on archive or restore. A task with on-disk children cannot be archived
or removed until those children have been closed individually. A nested archive
records the directory parent in its manifest and can be restored only under an
active parent.

## Worktree base selection

For repositories with `origin`, both `create --repo` and `add` fetch its branches
before creating a worktree, including when resuming a local branch. With no
`--from`, the base is the latest remote default branch, normally
`origin/master` or `origin/main`. Resolve the default from the remote's current
HEAD, not a cached default-branch name. A fetch or lookup failure stops the operation.

- `--from feature` or `--from origin/feature` selects the freshly fetched
  `origin/feature`, even when a local `feature` branch exists. A missing remote
  branch stops the operation instead of falling back to a local branch.
- Only at the user's explicit request, use `--from refs/heads/feature` for a local
  base, or `--from <commit-SHA>` / `--from refs/tags/<tag>` for a pinned revision.
- An existing destination branch stops creation. To resume a local task branch,
  use `--use-existing-branch`, optionally with `--branch <name>`. This attaches its
  current local tip without resetting or updating it. It cannot be combined with
  `--from` and also works when `create` routes to `add` for an existing task.

Repositories without `origin` support an explicitly selected local base with
`--from refs/heads/<branch>`, a full ref or commit SHA, and resuming a branch with
`--use-existing-branch`. They do not fetch or create an artificial remote.
Omitting a base or using a short branch name still fails rather than choosing
local `main` implicitly. A configured but unreachable `origin` remains an error,
even for an explicit local base or resumed branch.

`--dry-run` does not fetch or create worktrees. Its preview uses cached branch
tips, so a real run can discover newer commits or branch conflicts.

## Optional integrations and briefing repair

- `--vscode` on create/add generates `.vscode/launch.json` and updates the root
  `.code-workspace` file. `--defer-vscode` postpones its folder-list change.
- `vscode add|remove|status <task>` controls that entry separately. Applying the
  folder list may reload a running VS Code/Cursor window.
- `--environment` on create/add, or `compose <task>`, generates
  `tasks/<task>/process-compose.yaml` from `environments/process-compose.yaml` or the workspace owner's configured `compose.source` (see [setup](setup.md)).
  `--compose-source <file>` selects another source and implies `--environment` on
  create/add. Resolve the flag relative to the current directory and source
  `working_dir` entries relative to the source file's directory. Regeneration replaces
  the task file without starting the environment; its header shows how to reuse the same source.
- `briefing init <task> [--title <text>] [--goal <text>]` repairs missing instruction/briefing files in an existing
  directory and preserves files already present.

## Doctor's task contract

A task needs a directory, `AGENTS.md`, and a briefing with YAML, a single H1, and
one meaningful `## Goal`. The
directory name identifies the task; an old front-matter `task` field is ignored.
Declared reference and standalone repositories must exist with usable Git
metadata. Branches are read separately from Git. Broken configured artifact links are errors.
Detached HEAD or unrecorded repositories may produce warnings.

`group` accepts a literal name or `$field`, including custom front-matter fields.
Doctor reports invalid group definitions as errors and missing referenced values
as warnings. List/show JSON includes the saved `group` and a `resolvedGroup` with
its value as `id`, a display `label` and the referenced `field`, or `null` when
ungrouped. `$epic` uses `epic_title` for the label when available.

Issue tracker metadata, acceptance criteria, VS Code and local environments are optional. Their
absence does not invalidate a research task. Doctor does not equate structural
validity with permission to implement or publish.

## Validation

Run `bash <workspace>/tools/run-with-node.sh npm test` from `scripts/`.
Tests use disposable task roots, local repositories and local bare remotes. New
filesystem tests must import `test/scratch.mjs` before helper modules. No live
service or remote Jira/GitHub mutation belongs in these tests.
