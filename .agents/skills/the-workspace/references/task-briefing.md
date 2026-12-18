# Task briefing — enrich and maintain

Read this before editing `tasks/<task>/<task>.md`, including during implementation
and verification, not only after `create` or `add`. Keep events in the separate journal.

## Source of truth for file shape

The CLI can scaffold the task instruction and briefing files via [`.agents/skills/the-workspace/scripts/lib/briefing.js`](../scripts/lib/briefing.js):

| File | Generator | Role |
|------|-----------|------|
| `tasks/<task>/AGENTS.md` | `renderTaskIndex` | Pointer to this task's briefing; add [scoped instructions](agents-patterns.md) only when needed |
| `tasks/<task>/<task>.md` | `renderTaskBriefing` | Live briefing — YAML front-matter (machine fields), then prose |

`<task>.md` starts with a front-matter block the CLI owns; everything below the
`---` is prose the agent owns. Edit prose freely; change front-matter fields only
when the fact itself changed (branch, base, repos, Jira link).

```yaml
---
group: $jira.epic
based_on: worker-wiring
pr_base: worker-wiring
jira:
  url: https://example.invalid/browse/APP-42
  issue_id: APP-42
  epic: https://example.invalid/browse/APP-10
  epic_title: Example epic summary
  initiative: https://example.invalid/browse/APP-1
  initiative_title: Example initiative summary
repos:
  - services/publisher
---
```

Values are facts, never state: put the Jira URL there, not `**In Progress**`.
Anything needing a sentence (why a base is unmerged, which commit a slice sits on)
belongs in the prose below.

Do **not** copy markdown templates here — edit the generated files in place. Re-scaffold only after accidental delete:

```bash
node .agents/skills/the-workspace/scripts/task.mjs briefing init <task> --title "<ISSUE-KEY> — <short title>"
```

`<task>.md` is the **live task bootstrap** for the next agent session — not a copy of an issue or research notes. Link out; keep it short.

**Not** the same as the **handoff** skill (compacts an *ended conversation* to OS temp). `<task>.md` lives with the task, is updated across sessions, and answers “how do I start / continue this task?”

Task titles should describe the task concisely. Do not automatically prefix them
with the group name; grouping metadata already supplies that context. Preserve a
prefix when the user explicitly requests it or it is needed for the title's meaning.

## Keep the briefing focused and current

The briefing should give the next agent enough context to continue: the current
goal and scope, essential constraints, a short implementation summary, remaining
work or open questions, and links to the relevant materials.

Use roughly 500–800 words outside `Session log` and YAML front-matter as a soft
size budget. Shorter is fine. Preserve necessary requirements rather than cutting
them to meet a count; move detailed material behind links when the body grows.

- Keep product specifications, feature inventories, architecture details, research
  and verification evidence in their relevant maintained documents. Link to them
  from the briefing instead of repeating their contents. Use existing documents
  where possible; create a separate document only when the detail warrants one.
- Update existing prose when the task changes. Keep the Goal, current scope and
  acceptance criteria aligned with the work actually being pursued. Replace
  superseded descriptions instead of appending another version alongside them.
- Revisit proposals and open questions after a decision or implementation. Record
  confirmed decisions in the relevant current section and remove resolved or
  superseded proposals from the active list.
- Consolidate repeated requirements. When moving detail, preserve its meaning and
  leave a direct link to its maintained location. Do not silently drop confirmed
  requirements or unresolved constraints.
- After a meaningful stage or scope change, review the body for obsolete facts,
  duplication and material that can be linked. The next step should be clear
  without reconstructing the task from the journal.

These maintenance rules apply to the briefing body. Never add a Session log
section. Preserve any legacy log until explicitly migrating it with the CLI.

## Validate without a client

Run `doctor <task> --briefing-only --json` to check the briefing without Git.
The file must begin with a YAML mapping (an empty block is valid), have one H1
title and a non-empty `## Goal`. Known metadata fields must have the expected
types. Duplicate Goal or Session log sections are errors. An empty legacy log,
long entries, and a body over 800 words outside YAML and the log are warnings.
Other Markdown sections and custom YAML keys are allowed.

A client can import `validateBriefing(content, { task, previousContent })` from
`scripts/lib/catalog.js`. This read-only function returns `{ ok, findings }`.
Provide the actual previous file contents to check that earlier Session log
entries were preserved and any new ones were appended. A standalone doctor run
does not have that history.

## When to create vs update

| Command | Briefing action |
|---------|-----------------|
| `create` | CLI scaffolds index and briefing — **enrich** `<task>.md` from verified sources |
| `add` | CLI appends new repo paths + a journal entry — **enrich** if fields still placeholders |
| `remove` | Task files deleted with the task folder — no action |

## Add the first repository

A task with just its instructions and briefing is valid. Use `add <task> --repo
<path>` to attach its first repository. The helper preserves the existing files,
records the repository and appends a journal entry. Use `create` without
`--repo` when research or planning comes first.

## How to enrich (when a ticket or URL is known)

1. **Issue** — summarize the goal and scope, copy only relevant acceptance
   criteria, and link the source. Preserve existing associations; editing the
   briefing does not change the source issue.
2. **Related plans** — link relevant plans or design documents under **References**.
3. **Stacked branch** — when starting from a prerequisite branch, record why and
   keep `based_on` and `pr_base` with the other metadata. Link the prerequisite,
   but verify its current status separately rather than caching it here.

If there is no ticket, write **Goal** from the user's intent. Omit **Acceptance criteria** when they are not yet known.

Update **AGENTS.md** title only if the issue summary changes materially.

## Front-matter fields

| Field | When to set |
|-------|-------------|
| `group` | Optional literal group name or `$field` reference to a front-matter field path. Separate levels with `/`, for example `$jira.initiative/$jira.epic`. Jira links alone do not assign a group. |
| `tags` | Optional list of strings, e.g. `[frontend, "priority:high"]`. Use `value` or `type:value`; the first colon separates the type. |
| `parent` | Optional logical parent ID for a flat task. A nested task must omit it; its directory supplies the parent. |
| `based_on` | Only when `create` / `add` used `--from <source-branch>` |
| `pr_base` | When `based_on` is set — same branch while it exists on `origin` (stacked PR). After prerequisite merges, rebase onto default or retarget PR to `master` / `main` |
| `jira` | Optional mapping with `url`, `issue_id`, `epic`, `epic_title`, `initiative` and `initiative_title` for Jira-specific facts. Older scalar `jira`, `epic` and `epic_title` fields remain readable. |
| `repos` | One entry per worktree: repo path under `repos/`. The worktree lives at `tasks/<task>/<basename>/` |

Tags belong to the task, not its conversations or group. Omitted `tags` and an
empty list mean no tags. Values are case-sensitive; surrounding whitespace is
trimmed and duplicates are removed without changing order. Both the type and
value must be non-empty, and a tag must fit on one line. Quote YAML-looking
values such as `"true"` or `"123"` so they remain strings. Types are open-ended
and have no prescribed appearance or behavior.

Use `task.mjs tags <task> --add-tag <tag> --remove-tag <tag>` for incremental
edits. The shared `updateTaskTags` API preserves other metadata and prose and
reads the latest file before applying additions and removals. The briefing must have YAML front-matter. Tags are not inherited or copied by `new`.

`parent` relates tasks independently of Jira and grouping. A task can itself have
children and a parent. Children are derived from other briefings, not stored in a
second list. No group, branch, repository, runtime setting or status is inherited.
Task files stay in their own directories. Parent links resolve across active tasks and `.the-workspace/archive/tasks/`.

Use one task ID, not a path, URL, list or title. Missing parents and unreadable
parent briefings produce warnings. Invalid IDs, self-links and cycles are errors.
Relations with errors remain visible for correction and do not hide the briefing.
Renaming a task requires updating references to its ID. Deleting a parent leaves
its children's references visible as missing; it does not delete the children.

Keep Jira hierarchy links in References.

Archived task materials live under `.the-workspace/archive/tasks/<task>/`.
Their briefings retain their metadata and prose. Commit snapshots and the
archive date belong to `.task-archive.json` next to the briefing; see
[archive and restore](commands.md#archive-and-restore). Active and archived task
IDs share one identity, so do not create another active task using an archived ID.
Task relations remain independent of archival and resolve across both catalogs.

Task identity comes from the directory name, not the full path. The ID must be
unique across top-level, nested and archived tasks. Do not add a front-matter
`task` field; older copies of that field are ignored.

Group references use the field's value as the group identity. Equal resolved
values share a group, whether written as a literal name or read from different
fields. For example, `group: Publishing` and `group: $project` with
`project: Publishing` select the same group. Custom fields need no registration.

Known fields can supply display metadata. `$jira.initiative` uses `jira.initiative_title`. `$jira.epic` uses `jira.epic_title`, and legacy `$epic` uses `epic_title` when present,
otherwise the epic URL. Two different URLs stay separate even with the same title.
Other fields display their value directly. Renaming a title does not move tasks
between groups; changing the referenced value does.

References read a field path once, including nested paths such as `$jira.epic`. Text, finite numbers and booleans are
supported; numbers and booleans become text. A missing or empty value leaves the
task ungrouped and produces a doctor warning. Lists and objects as resolved values, an empty `$`
reference and `$group` are invalid. Each level resolves independently; a missing level leaves the task ungrouped. Omitting `group` leaves a task ungrouped.

Branches belong to individual repositories and are read from Git. Do not add a
workspace-level `branch` field or require matching branches across repositories.
Old `branch` fields remain readable for compatibility but do not constrain work,
validation or repository additions. `based_on` and `pr_base` describe creation or
PR intent; inspect the relevant repository and live PR before using them.

## Section semantics

| Section | Content |
|---------|---------|
| **Goal** | One sentence from issue summary or user intent |
| **Out of scope** | Bullets from issue, or `—` |
| **Acceptance criteria** | `- [ ]` items from issue or plan, or `—` if unknown |
| **References** | Relative paths or URLs — read these; do not duplicate their content in the briefing |
| **Suggested skills / Ship workflow / Local runtime** | Optional, only for task-specific guidance not already in `AGENTS.md` |

## Shipping

Task setup and implementation do not imply permission to open a pull request or
change an issue. Record task-specific shipping instructions only when relevant
and follow the workspace's policy for authorized shipping.

## Journal

Read `journal.md` beside the briefing only when history is needed (`task-journal.md`
for the task named `journal`). For a meaningful event, run from the workspace root:

```sh
node .agents/skills/the-workspace/scripts/task.mjs journal add <task> 'Opened PR #140.'
```

The CLI appends the UTC date and one line. Record events, not live status. Task
creation and repository attachment already record their own entries. Do not edit
history by hand. The journal does not replace updating the current briefing.

For older tasks, leave `## Session log` in place unless asked to migrate it.
Preview with `task.mjs journal migrate <task> --dry-run`, then omit `--dry-run`
to move the section before newer entries in the journal. Check both files.

- Name the change or decision; omit lists of implementation details.
- Keep test counts, commands, coverage lists, performance measurements and
  validation narratives out of the entry. Link existing evidence where useful.
- Do not create a separate report just to shorten a log entry. Retain detailed
  evidence only when it is useful for continuing or reviewing the task.
- Do not rewrite, delete or reorder existing entries. Append corrections instead.

Examples:

- `YYYY-MM-DD — Task created.`
- `YYYY-MM-DD — Documented the startup checks.`
- `YYYY-MM-DD — Opened PR #140.`

Follow the applicable `AGENTS.md` instructions and read the selected task's own
briefing. Working on a nested task does not require reading its parent's briefing.

## Attachment resolution

When the user attaches or `@`-references a task file without a full path, resolve from the **attached file** or explicit path — never from recently viewed / open tabs. Prefer **`@<task>.md`** over `@AGENTS.md`. See [`AGENTS.md` § Resolving task context](../../../../AGENTS.md#resolving-task-context).

Cross-references to other tasks: link `tasks/<other-task>/<other-task>.md`, not `AGENTS.md`.

## Pull request base (stacked tasks)

When the **user asks to open a PR** and `based_on` is set in the `<task>.md` front-matter:

1. Before `gh pr create`, verify the branch still exists: `git ls-remote --heads origin <source-branch>`.
2. If yes → `gh pr create --base <source-branch> …` (stacked PR on the prerequisite).
3. If the PR was already opened against the repo default → `gh pr edit <number> --base <source-branch>`.
4. If the source branch was merged or deleted → use `master` / `main` and note in the journal; rebase if needed before merge.
