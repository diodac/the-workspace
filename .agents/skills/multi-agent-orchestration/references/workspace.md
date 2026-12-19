# Optional: The Workspace

Follow the current `AGENTS.md`, task briefing, tool contracts and available skills. These mappings do not grant permission or require the desktop app.

- Use `the-workspace` to resolve the parent task and prepare nested tasks and worktrees for independent deliverables. Read its briefing contract before updating current decisions or recording significant events with `journal add`. Do not replace the required briefing format with the generic template.
- For authorized Pi assignments use `workspace_delegate` under local rules. Point the worker at the prepared directory. Use `spawn` for a new worker, `continue` after its report, and `steer` or `cancel` for an active child assignment. Wait for the final report before reassigning. A `peer` request is one-off, not a managed child.
- A requested separate discussion uses a detached thread, not an assignment awaiting a report. Starting an independent Pi with `workspace_start_task` requires an explicit request; creating a task is not permission to start Pi.
- Use `herdr-core` for terminals and long-running commands, not as a workaround for delegation limits. Use `the-workspace-app` for task links when applicable. If a capability is missing, report that constraint rather than assuming it exists.
