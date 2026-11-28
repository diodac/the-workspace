---
name: the-workspace-app
description: >-
  Link to tasks in The Workspace desktop app. Use when reporting a newly
  created task or directing a user to an existing task tab in the app.
---

# The Workspace app

When reporting a new task or pointing the user to a task in the app, use a
Markdown link with the actual task ID:

```markdown
[Open task: segmentation-lease-performance](workspace://task/segmentation-lease-performance)
```

Use the ID returned by `task.mjs`, not the title, Jira key, briefing path, or
parent path. A nested task uses just its own ID. The app opens or selects the
existing task tab in the current workspace. These links work in the app's Pi
terminal and rendered Markdown, not in an external browser. Keep the label
meaningful and include the briefing path when the user needs to find it outside
the app.

Do not generate **Open in Workspace** response links. The app's Pi extension
adds them automatically for the live conversation.
