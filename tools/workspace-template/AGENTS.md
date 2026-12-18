# The Workspace

- Tasks live in `tasks/`. Read a task's `AGENTS.md` and briefing before making changes. Use the nearest task directory when tasks are nested; ask if the task is unclear.
- Before editing a briefing, read the [briefing contract](.agents/skills/the-workspace/references/task-briefing.md). Keep current decisions and next steps in the briefing. Record events separately with `task.mjs journal add <task> '<event>'`. Read history only when needed.
- `repos/` is for reference clones. Make code changes in task worktrees, not in those clones. Use the workspace CLI to attach repositories.
- Use the [the-workspace skill](.agents/skills/the-workspace/SKILL.md) for task setup, worktrees, and lifecycle operations. Prefer explicit task IDs and repository paths.
- Do not copy credentials, local agent configuration, or private workspace state into a repository.
