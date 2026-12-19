# Plan by outcome

A task holds a result and its acceptance criteria. It survives a change of agent. An agent owns an assignment. A context is what that agent sees; a new task title alone does not give a reviewer a fresh context.

- Create a task for each new independently acceptable result, not for each message or retry. Name one owner, one intended consumer and the evidence that will let that consumer proceed.
- Keep discussion separate. A thread for exploring designs, improving the method or reviewing mistakes produces hypotheses, not work orders or approved decisions.
- Before splitting work, appoint one owner for shared definitions, input versions, output format, tolerances and checks. Record prerequisites for each task. If the contract changes, mark affected results stale and block their consumers until rechecked.
- Keep shared sources read-only. Give each writer a separate area and exclusive ownership of the files they change. Name one integrator for common edits. Separate copies do not resolve competing changes to the same target.
- Check for shared machines, databases, ports, quotas and datasets. Isolate them or schedule turns. Reserve the measurement environment exclusively from setup through capture. Record conditions and release it after use. Repeat contaminated measurements; allow unrelated preparation only if it cannot interfere.

## Preserve continuity

Keep current decisions, constraints, owners, accepted versions, open questions and next action in an authorized durable record. Keep dated events, reasons and source links in a journal, not a second live plan. Store reports with the evidence they reference. If writing is prohibited, give the user a handoff to save and state what remains unsaved.

Test the handoff: can a replacement find the inputs, identify the last accepted result and reproduce the next check without reading the chat? Add only what is missing.
