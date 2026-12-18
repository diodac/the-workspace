---
name: the-workspace
description: >-
  Create, extend, inspect, archive, restore or delete file-based task spaces.
  Use for task setup, nested tasks, repository worktrees, isolated spaces,
  and maintaining or validating task briefings and journals.
---

# The Workspace

The files are the contract; no application is required. A task has an `AGENTS.md`
and a `<task>.md` briefing with a meaningful Goal. Repositories, issue tracker
links and local runtime are optional. The directory name is the globally unique task ID.

## Find the task

Use, in order: an attached briefing or task `AGENTS.md`; an explicit path, ID or
issue key; the innermost task containing the working directory. If still unclear,
list tasks and ask. Do not infer the task from open tabs or recent sessions.
A child under `<parent>/tasks/<child>/` has its own briefing and worktrees.
Instruction scope follows the directory tree through native `AGENTS.md` support.

## Choose the procedure

Paths below are relative to the workspace root. Read only what the operation needs:

- `.agents/skills/the-workspace/references/setup.md` — create, nest or extend a task and capture work in an existing group.
- `.agents/skills/the-workspace/references/agents-patterns.md` — use only when adding task-specific or subtree-wide instructions to `AGENTS.md`.
- `.agents/skills/the-workspace/references/commands.md` — CLI options, worktree bases, isolated spaces, validation and archive semantics.
- `.agents/skills/the-workspace/references/task-briefing.md` — read before editing a briefing or recording task events.
- `.agents/skills/the-workspace/references/close-task.md` — archive, restore, or preview and permanently remove a task.

Run the helper from the workspace root:

```sh
node .agents/skills/the-workspace/scripts/task.mjs <command>
```

When reporting a new task or pointing to an existing one in the desktop app,
use the [the-workspace-app skill](../the-workspace-app/SKILL.md) for the link format.

## Guardrails

- Edit task code in its worktrees, not its reference clones under `repos/`.
  The root `AGENTS.md` permits in-place maintenance of user-approved editable
  checkouts. In an isolated task space, edit only that space's worktrees. Use
  `add` or `space-add` rather than creating a task worktree by hand.
- When a source has `origin`, fetch and resolve its base live. Do not fall back
  to stale refs. Use a local base or reuse a branch only on explicit instruction.
- Local task operations do not change issue trackers, open pull requests or run
  services. Follow the workspace's own policy for those operations.
- After a decision, milestone or scope change, check whether the next session
  can continue from the briefing alone. Replace stale plans and resolved questions
  with the current decision and next step. Do not append a progress report.
- Record significant events with `journal add <task> '<event>'` (one short line).
  Never append to an old Session log or migrate it without a request. Read history
  only when needed. Routine replies and repeated checks need no entry.
  Run `doctor` before handoff; use `--briefing-only` to check just the document.
- Preserve dirty worktrees. Archive and permanent deletion are distinct; delete
  only when requested. Do not commit, publish or change unrelated runtime state
  without authorization.
