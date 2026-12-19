---
name: multi-agent-orchestration
description: Coordinate an explicitly requested multi-agent project across tasks and sessions. Assign independent outcomes, verify evidence and keep decisions stable. Do not select automatically.
disable-model-invocation: true
---

# Multi-agent orchestration

Use only at the user's request. Example: “Run this project with multi-agent-orchestration. Delegate implementation and review, ask me about business decisions and make technical decisions yourself.”

Use this model when separate contexts reduce bias, independent work saves time or handoffs span sessions. If doing and checking one small change costs less than preparing and reviewing a handoff, keep one task and do it directly if authorized. Honor explicit requirements for delegation or independent review even then.

## Coordinator's loop

1. **Agree on the mandate.** Capture the goal, success criteria, constraints, sources, decision rights and authorized stages in a [project briefing](templates/project-briefing.md). Resolve only gaps that block safe progress. The skill grants no permission to delegate, incur costs, access data, publish or pass authority onward. Check actual instructions first.
2. **Plan by outcome.** Keep the main conversation. Define the next independently testable results, owners, consumers and dependencies. Agree on versions and reserve resources using the [operating model](references/operating-model.md). Leave later stages provisional.
3. **Assign ready work.** Send each owner a self-contained [assignment](templates/assignment.md). Run only independent work in parallel. Follow the [delegation rules](references/delegation.md) for missing agents, interruptions and handoffs. Never silently take over an assigned stage.
4. **Check the result.** Use the [report](templates/agent-report.md) to locate primary evidence. Apply the [acceptance checks](references/verification.md) yourself. Return defects to the author; use a different agent in a fresh context for independent judgment.
5. **Decide and continue.** Apply the [decision rules](references/decision-making.md) before changing direction. Record what changed and why. Release approved dependent work as soon as its prerequisites pass, without asking again. Keep unrelated work moving. Stop at the boundary of consent.
6. **Close against the goal.** Verify the combined result, account for every criterion and outstanding assignment, release reservations and save the evidence and next step. If a required check remains open, report a blocker, not completion. Tell the user what matters, why, remaining risks and any decision needed. Skip routine report-by-report updates.

Use existing project records rather than duplicating templates. No particular runtime is required. In The Workspace, also read the [optional integration](references/workspace.md).
