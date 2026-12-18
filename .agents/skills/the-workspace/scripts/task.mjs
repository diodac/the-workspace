#!/usr/bin/env node
import { createConversationWorkspace, attachConversationRepository } from './lib/conversation-workspaces.js';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { resolveWorkDir } from './lib/paths.js';
import { createTaskSpace } from './lib/create.js';
import { addReposToTaskSpace } from './lib/add.js';
import { archiveTask, restoreTask } from './lib/archive.js';
import { inspectTaskRemoval } from './lib/task-lifecycle.js';
import { removeTaskSpace } from './lib/remove.js';
import { runDoctor } from './lib/doctor.js';
import { runVscodeCommand } from './lib/workspace.js';
import { regenerateTaskProcessCompose } from './lib/compose.js';
import { initTaskBriefing } from './lib/briefing.js';
import { listTasks, readTask, updateTaskTags } from './lib/catalog.js';
import { createGroupedTask, createChildTask } from './lib/new.js';

import { updateJournal } from './lib/journal.js';

const usage = `Agent helper: task.mjs <command> [arguments]\nCommands: new <task> --same-group-as <task> --title <text> --goal <text>\ncreate <task> --goal <text> [--under <parent-id>], add <task> --repo <path>, remove <task>, doctor [task...] [--briefing-only] [--json]\nReads: list [--all|--archived] --json, show <task> --json\nLifecycle: archive|restore <task> [--dry-run] [--json], remove-preview <task> --json\nTags: tags <task> [--add-tag <tag>] [--remove-tag <tag>] [--json]\nWorkspaces: space-create <task> --space <id> [--parent-space <id>], space-add <task> --space <id> --repo <path> [--from <ref>]
Journal: journal add <task> <message> | journal migrate <task> [--dry-run] [--json]
Optional integrations: vscode add|remove|status <task>, compose <task> [--compose-source <file>]\nBriefing repair: briefing init <task> [--title <text>] [--goal <text>]\nOptions: --title <text>, --goal <text>, --repo <path> (repeatable), --branch <name>,\n--from <ref>, --use-existing-branch, --vscode, --environment, --compose-source <file> (implies --environment), --defer-vscode,\n--delete-merged-branch, --dry-run, --json.\nNew task: --same-group-as <task>, --parent <task>, --reference <text> (repeatable). See ../references/commands.md.\n`;
try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    repo: { type: 'string', multiple: true }, branch: { type: 'string' }, from: { type: 'string' },
    title: { type: 'string' }, goal: { type: 'string' }, help: { type: 'boolean', short: 'h' },
    all: { type: 'boolean' }, archived: { type: 'boolean' },
    'dry-run': { type: 'boolean' }, json: { type: 'boolean' }, vscode: { type: 'boolean' },
    environment: { type: 'boolean' }, 'compose-source': { type: 'string' }, 'defer-vscode': { type: 'boolean' },
    'use-existing-branch': { type: 'boolean' }, 'delete-merged-branch': { type: 'boolean' },
    'briefing-only': { type: 'boolean' }, adopt: { type: 'boolean' }, 'same-group-as': { type: 'string' },
    'add-tag': { type: 'string', multiple: true }, 'remove-tag': { type: 'string', multiple: true },
    parent: { type: 'string' }, under: { type: 'string' }, reference: { type: 'string', multiple: true },
    space: { type: 'string' }, 'parent-space': { type: 'string' },
  } });
  if (values.help) { console.log(usage); process.exit(0); }
  const [command, task, ...extra] = positionals;
  if (values['compose-source'] !== undefined && !['compose', 'create', 'add'].includes(command)) {
    throw new Error('--compose-source is only supported by compose, create and add.');
  }
  if (values.under !== undefined && command !== 'create') throw new Error('--under is only supported by create.');
  const newOnly = ['same-group-as', 'parent', 'reference'];
  if (command !== 'new' && newOnly.some((name) => values[name] !== undefined)) {
    throw new Error('--same-group-as, --parent and --reference are only supported by new.');
  }
  if (!['space-create', 'space-add'].includes(command) && (values.space || values['parent-space'])) throw new Error('--space and --parent-space require a workspace command.');
  if (command !== 'tags' && (values['add-tag'] || values['remove-tag'])) throw new Error('--add-tag and --remove-tag are only supported by tags.');
  if (command !== 'list' && (values.all || values.archived)) throw new Error('--all and --archived are only supported by list.');
  if (command !== 'doctor' && values['briefing-only']) throw new Error('--briefing-only is only supported by doctor.');
  const requireTask = () => { if (!task || extra.length) throw new Error(`${command} requires exactly one task.`); };
  const options = { task, branch: values.branch ?? task, fromBranch: values.from, repoArgs: values.repo ?? [],
    title: values.title, goal: values.goal, dryRun: values['dry-run'] ?? false,
    vscode: values.vscode ?? false, environment: values.environment || values['compose-source'] !== undefined,
    composeSource: values['compose-source'],
    deferVscode: values['defer-vscode'] ?? false, useExistingBranch: values['use-existing-branch'] ?? false,
    deleteMergedBranch: values['delete-merged-branch'] ?? false, adopt: values.adopt ?? false };
  switch (command) {
    case 'journal': {
      const [id, message] = extra;
      if (!(task === 'add' && extra.length === 2 || task === 'migrate' && extra.length === 1)) {
        throw new Error('Use journal add <task> <message> or journal migrate <task>.');
      }
      for (const name of Object.keys(values)) if (!['dry-run', 'json'].includes(name)) throw new Error(`journal does not support --${name}.`);
      const result = updateJournal(id, { message, migrate: task === 'migrate', dryRun: values['dry-run'] });
      const action = !result.changed ? 'No Session log to migrate' : result.dryRun ? 'Would update' : 'Updated';
      console.log(values.json ? JSON.stringify(result) : `${action}: ${result.journalPath}`);
      break;
    }
    case 'new': {
      requireTask();
      const supported = new Set(['same-group-as', 'title', 'goal', 'parent', 'reference', 'dry-run', 'json']);
      for (const name of Object.keys(values)) {
        if (!supported.has(name)) throw new Error(`new does not support --${name}. Use add to attach repositories later.`);
      }
      const result = createGroupedTask({ task, sameGroupAs: values['same-group-as'],
        title: values.title, goal: values.goal, parent: values.parent,
        references: values.reference, dryRun: options.dryRun });
      console.log(values.json ? JSON.stringify(result) : `${result.dryRun ? '[dry-run] Would create' : 'Created'} task ${result.task} in group "${result.resolvedGroup.label}": ${result.briefingPath}`);
      break;
    }
    case 'space-create':
    case 'space-add': {
      requireTask();
      const supported = new Set(command === 'space-create' ? ['space', 'parent-space', 'json'] : ['space', 'repo', 'from', 'json']);
      for (const name of Object.keys(values)) if (!supported.has(name)) throw new Error(`${command} does not support --${name}.`);
      if (!values.space) throw new Error('--space is required.');
      if (command === 'space-add' && values.repo?.length !== 1) throw new Error('Provide exactly one --repo.');
      let result;
      const log = console.log;
      try {
        if (values.json) console.log = () => {};
        result = command === 'space-create' ? createConversationWorkspace({ task, id: values.space, parent: values['parent-space'] ?? null }) : attachConversationRepository({ task, id: values.space, repository: values.repo[0], from: values.from });
      } finally { console.log = log; }
      console.log(JSON.stringify(result));
      break;
    }
    case 'create': {
      requireTask();
      if (values.under === undefined) { createTaskSpace(options); break; }
      const supported = new Set(['under', 'title', 'goal', 'dry-run', 'json']);
      for (const key of Object.keys(values)) {
        if (!supported.has(key)) throw new Error(`Nested create does not support --${key}. Use add to attach repositories separately.`);
      }
      const result = createChildTask({ task, under: values.under, title: options.title ?? task, goal: options.goal,
        dryRun: options.dryRun, workspaceRoot: path.dirname(resolveWorkDir()) });
      console.log(values.json ? JSON.stringify(result) : `${result.dryRun ? '[dry-run] Would create' : 'Created'}: ${result.briefingPath}`);
      break;
    }
    case 'add': requireTask(); addReposToTaskSpace(options); break;
    case 'archive':
    case 'restore':
    case 'remove-preview': {
      requireTask();
      const supported = new Set(command === 'remove-preview' ? ['json'] : ['json', 'dry-run', 'defer-vscode']);
      for (const name of Object.keys(values)) if (!supported.has(name)) throw new Error(`${command} does not support --${name}.`);
      const result = command === 'remove-preview' ? inspectTaskRemoval({ task }) : command === 'archive' ? archiveTask(options) : restoreTask(options);
      console.log(values.json ? JSON.stringify(result) : JSON.stringify(result, null, 2));
      break;
    }
    case 'remove': requireTask(); removeTaskSpace(options); break;
    case 'doctor': runDoctor({ tasks: positionals.slice(1), json: values.json, briefingOnly: values['briefing-only'] }); break;
    case 'list': {
      if (task) throw new Error('list does not accept a task.');
      const result = await listTasks({ includeArchived: Boolean(values.all || values.archived) });
      if (values.archived) result.tasks = result.tasks.filter((task) => task.archived);
      if (values.json) console.log(JSON.stringify(result));
      else for (const item of result.tasks) console.log(`${item.id}\t${item.error ?? item.title}`);
      break;
    }
    case 'tags': {
      requireTask();
      const supported = new Set(['add-tag', 'remove-tag', 'json']);
      for (const name of Object.keys(values)) {
        if (!supported.has(name)) throw new Error(`tags does not support --${name}.`);
      }
      const edits = { add: values['add-tag'] ?? [], remove: values['remove-tag'] ?? [] };
      const result = edits.add.length || edits.remove.length ? await updateTaskTags(task, edits) : await readTask(task);
      console.log(values.json ? JSON.stringify(result) : result.tags.join('\n'));
      break;
    }
    case 'show': {
      requireTask(); const result = await readTask(task);
      console.log(values.json ? JSON.stringify(result) : result.content); break;
    }
    case 'compose': requireTask(); regenerateTaskProcessCompose(task, options); break;
    case 'vscode':
      if (!task || extra.length !== 1) throw new Error('vscode requires add|remove|status and a task.');
      runVscodeCommand(task, extra[0], { dryRun: options.dryRun }); break;
    case 'briefing': {
      if (task !== 'init' || extra.length !== 1 || Object.keys(values).some((key) => !['title', 'goal'].includes(key))) {
        throw new Error('Use briefing init <task> [--title <text>] [--goal <text>].');
      }
      const { indexPath, briefingPath } = initTaskBriefing(extra[0], { title: values.title, goal: values.goal });
      console.log(`Task index: ${indexPath}\nTask briefing: ${briefingPath}`);
      break;
    }
    default: throw new Error(usage);
  }
} catch (error) { console.error(`Error: ${error.message}`); process.exitCode = error.exitCode ?? 1; }
