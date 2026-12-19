# Set up or extend a task

Choose a short task slug from the stated purpose and check for an existing task.
For work from an issue tracker, use the workspace's naming convention and link
the source issue in the briefing. Local setup does not change issue status.

Create the task first. Give it a title and a concrete Goal. This does not require
repositories or local services. Read the briefing contract before enriching it.

## Nested task pilot

```sh
bash tools/run-with-node.sh node .agents/skills/the-workspace/scripts/task.mjs create review-notes \
  --under release-prep --title 'Review notes' --goal 'Capture unresolved release risks.'
```

The parent must be an active task. The child gets its own instructions and briefing
under `tasks/release-prep/tasks/review-notes/`. Run `show review-notes --json` to
see its location. Instruction scope follows the directory hierarchy using the
agent's native `AGENTS.md` support. The parent's briefing is not inherited.

Use the child ID for `add`, `doctor` and isolated worktrees. The pilot does not
move existing tasks or generate editor/runtime configuration for nested tasks.
Archive or remove children individually before closing their parent. A restored
child goes back under its active parent; restore the parent first if necessary.

## Quick capture in an existing group

For requests such as "create another task in this group" or "split this into a
separate task in the same group", resolve the source task using the normal task
context rules. Use its ID with `new --same-group-as`; the helper resolves the group
from the briefing, including custom fields and epic labels.

Choose a stable task ID, a title and a self-contained Goal from the request. When
extracting a task from a conversation, capture the relevant agreed scope in the
Goal and pass selected source links with repeatable `--reference` arguments.
Do not copy the conversation history or assume the next agent can read it.

For example, if `release-prep` is a task in the intended group:

```sh
bash tools/run-with-node.sh node .agents/skills/the-workspace/scripts/task.mjs new workspace-quick-capture \
  --same-group-as release-prep \
  --title 'Quick task capture' \
  --goal 'Create tasks in an existing group from a short description.' \
  --reference '[Source task](../release-prep/release-prep.md)' \
  --json
```

In the example, the Markdown reference is relative to the new briefing, not to
this setup guide. The source task selects the group only. The optional `--parent <task-id>`
sets a logical link on an otherwise flat task. For physical nesting, use
`create --under` instead. New
tasks have no repositories or runtime integrations. Attach repositories later
with `add` when their scope is known.

`--dry-run --json` validates the specification and returns the intended paths,
metadata, title, Goal and references without writing files. It does not reserve
the ID. Real creation validates with doctor and returns the same fields with
`created: true`. An occupied ID fails without overwriting or adding a numeric
suffix. On a retry conflict, inspect the existing task before deciding whether
to reuse it or choose another ID.

## Add repositories and integrations

When adding code, resolve repository paths under `repos/` from explicit user input,
ticket components, references and existing code. Pass paths relative to `repos/`.
Ask about ambiguous choices. Keep local settings in the installed workspace's
`scripts/task.config.json`, never in the app checkout. The updater preserves this
file. It defines optional rules for
copying or linking artifacts from reference clones. No artifacts are copied or
linked by default. The helper does not install dependencies or start services.

`add` attaches the first or any subsequent repository. It preserves the briefing,
creates only the new repository's branch from the latest remote base, or an
explicit local base for a repository without `origin`, and leaves
branches in already attached repositories alone. Reusing a local branch requires
`--use-existing-branch`. Follow [base selection](commands.md#worktree-base-selection).
`create --repo` is a convenience for creating and attaching in one operation;
for an existing task it routes to `add`. An old `--adopt` invocation remains accepted
for compatibility, but new workflows do not need it.

Editor and runtime integrations are explicit. If you provide a root
`.vscode/launch.json`, `--vscode` generates task debug configuration and registers
the folder. By default it copies compound groups that reference a local configuration.
To select groups by exact name instead, set `launch.compounds` in `scripts/task.config.json`
(an array of names; `[]` selects none). `launch.stopAll` optionally overrides the
source boolean on selected groups. For example, merge these keys alongside `artifacts`:

```json
{
  "launch": { "compounds": ["Debug sample stack"], "stopAll": true },
  "compose": { "source": "environments/sample.yaml", "port": 4321 }
}
```

`--environment` generates Process Compose
from `environments/process-compose.yaml` if you provide that template. To change
the default, set `compose.source` in the same JSON file (relative to the workspace
root or absolute). `compose.port` (1–65535) adds a port to the generated startup
hint only for that template. `WORK_SPACE_PROCESS_COMPOSE` overrides the default;
`--compose-source <file>` takes precedence over both. This does not start services.
Neither integration is required by doctor. Regenerate the files
after adding repositories if you use these integrations.

Before reporting readiness, enrich the briefing from verified intent and run doctor.
Local filesystem setup does not authorize additional external actions.
