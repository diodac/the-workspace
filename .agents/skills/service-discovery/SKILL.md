---
name: service-discovery
description: >-
  Builds a working domain model of an unfamiliar service or assesses how a proposed change affects its consumers. Use only when explicitly invoked to understand a service, even without a planned change, or before a refactor, feature, data, reliability or performance change.
argument-hint: "service to understand or change to assess; optional focus and constraints"
disable-model-invocation: true
---

# Service discovery

**Explore a service** to explain what it does for whom and where that understanding ends. **Assess a change** to identify what would stay the same or change for a consumer. Use the questions below where they help, in any order.

Default to read-only inspection and a chat response. Invocation grants no permission to access networks or data, call or start services, run experiments, edit, publish or contact people. Respect the user's source limits. If a required source is inaccessible, ask for access, its contents or permission to proceed without it.

## What job does the service do?

Start with an actor trying to accomplish something. Learn the team's words for the objects, promises and exceptions that matter. Distinguish a business decision from the ID, record or event that carries it. Which rules belong here, and which belong to someone else?

## How does an ordinary case unfold?

Trace what a consumer actually uses back to its producer. Then follow a producer update forward. Look for the point where a choice becomes binding, when it becomes visible and whether an independent read can overtake propagation. A useful way to reconstruct a story is **prior state → action → response and side effects → next read**.

## What holds the behavior together?

Follow relevant data through creation, reuse, expiry and removal. Identify who can change it and what dependencies guarantee. Compare explicit contracts with behavior clients have historically relied on. Where topology or traffic matters, ask which processes handle reads and updates, what they share, and how ordinary demand differs from a burst of changes.

## What could prove this picture wrong?

Actively seek relevant evidence beyond the repository and the user's starting references, within authorized scope. Follow the uncertainty, not a source checklist:

- Product docs or Confluence explain intended rules. Jira records acceptance criteria and exceptions. Slack can reveal disputed terms or incidents; Git history, PRs and review comments can explain compatibility choices.
- Clients and neighboring services show actual assumptions. E2E tests show which outcomes are asserted, not whether they ran or what they miss. Where justified and authorized, a targeted mutation can expose a blind spot.
- Deployment configuration describes intended roles and defaults. Monitoring, logs and real data can show traffic, timing and states actually observed for a particular version and window.

Seek the cheapest counterexample that separates two plausible explanations. Check versions, clocks, initial state and the actual request before treating a difference as a defect. Keep intent, code, test results and runtime observations distinct. Describe unrun checks as proposals.

Share a short working model with the user early enough to correct it, not just when blocked. Invite a concrete correction to a term, rule or scenario. Ask who owns a disputed promise. When new evidence or human feedback changes the model, revise the conclusions that depended on it.

## What is enough for the next step?

**Exploration:** stop when you can explain a representative story, predict how a meaningful variation differs and point out where prediction stops. Return a concise domain model with its evidence and limits. No change or decision is required.

**Change assessment:** stop when the contrast supports a scoped recommendation. If a missing fact or policy could reverse it, explain why and give the smallest distinguishing check or owner question. A short decision card can capture the affected consumer, contrast, evidence and conclusion. This is not rollout approval.

Use the user's language and cite decisive sources next to claims. See [examples.md](examples.md) for both modes and common traps.
