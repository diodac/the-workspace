# Task operating patterns

The CLI gives every task a minimal `AGENTS.md`: a title and a pointer to its own
briefing. Add guidance only if it changes a decision the agent will make again:
what to investigate, which evidence to trust, or when to ask before acting.
These are examples to adapt, not templates to fill in or copy wholesale.

## Coordinate related work

Use this when the task coordinates several other tasks. Reviewing a workstream
and implementing one of its tasks are different jobs, even if the same agent
can do both.

```markdown
## When reviewing this workstream

Start with the related task briefings. Follow confirmed dependencies and check
current evidence before calling something blocked or done. Report what needs
attention, why it matters, and the next action. If sources disagree, say what
remains unverified. A review is not permission to modify other tasks or publish
changes.
```

This describes what to do during a review. It does not ask an agent working on a
nested task to review the whole workstream.

## Carry out one task

Use this when a task has a recurring decision that the general workspace rules
do not answer. State what counts as evidence and what to do if it is missing.

```markdown
## When verifying this task (not a nested task)

Check the behavior in this task's worktree. A passing build is not evidence
that the behavior works. If the check needs a shared environment you cannot
verify, report what passed locally and what still needs confirmation. Ask
before changing that environment.
```

## Place the rule where it applies

If a rule applies across tasks (for example, what evidence is required before
changing a shared interface), state that scope in their nearest common
ancestor's `AGENTS.md`. For guidance specific to one activity or task, name the
condition so it does not become a default for descendants. Rely on native
`AGENTS.md` scoping; don't copy rules into children or link instruction files to
simulate inheritance. Keep goals, acceptance criteria, task-specific checks
and current findings in the relevant briefing or evidence files.
