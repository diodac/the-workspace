import { readConversationWorkspace } from './conversation-workspaces.js';
import fs from 'node:fs';
import { archiveDirectory, readArchiveManifest, taskLocation } from './task-lifecycle.js';
import { validateBriefing } from './briefing-validation.js';
import { resolveTaskRelations } from './task-relations.js';
import path from 'node:path';
import { taskBriefingPath, taskIndexPath, taskClaudeMdPath } from './briefing-markdown.js';
import { die } from './errors.js';
import { parseTaskMeta } from './task-meta.js';
import { getWorktreeCurrentBranch, isGitRepo } from './git.js';
import {
  discoverActiveTasks,
  findActiveTask,
  loadConfig,
  resolveTaskDir,
  resolveWorkDir,
  validateTask,
} from './paths.js';
import { listWorktreeRepoDirs } from './worktrees.js';

/**
 * Claude Code reads AGENTS.md only while no CLAUDE.md exists in the directory or above
 * it, so a task CLAUDE.md hides the hub and task AGENTS.md from Claude.
 */
function checkNoClaudeMd(report, task, options) {
  const filePath = taskClaudeMdPath(task, options);
  try {
    fs.lstatSync(filePath);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  report.add('warn', 'claude',
    'CLAUDE.md makes Claude Code skip the hub and task AGENTS.md',
    `Delete ${filePath}; Claude Code reads AGENTS.md directly.`);
}

function createReport(task) {
  const findings = [];
  return {
    task,
    findings,
    add(severity, label, detail, hint) {
      if (!findings.some((item) => item.severity === severity && item.label === label && item.detail === detail)) {
        findings.push({ severity, label, detail, hint });
      }
    },
  };
}

function checkTaskRelations(report, task, options) {
  const archives = archiveDirectory(options.tasksDir);
  const ids = [...new Set([...listCandidateTasks(options.tasksDir), ...(fs.existsSync(archives) ? listCandidateTasks(archives) : [])])];
  const records = ids.filter((id) => !id.includes('..')).map((id) => {
    try {
      const { directory, archived, parent } = taskLocation(id, options);
      const manifest = archived ? readArchiveManifest(directory, id) : null;
      const file = fs.realpathSync(path.join(directory, `${id}.md`));
      const relative = path.relative(directory, file);
      const stat = fs.statSync(file);
      if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) || !stat.isFile() || stat.size > 2 * 1024 * 1024) {
        throw new Error('Unsafe or oversized briefing.');
      }
      const meta = parseTaskMeta(id, fs.readFileSync(file, 'utf8'));
      return { id, title: id, parent: parent ?? manifest?.parent ?? meta.parent, error: null };
    } catch (error) { return { id, title: id, parent: null, error: error.message }; }
  });
  const result = resolveTaskRelations(records).find((record) => record.id === task);
  for (const finding of result?.relations.issues ?? []) report.add(finding.severity, 'parent', finding.detail);
}

function inspectBriefing(report, task, taskDir, options) {
  const briefingPath = taskBriefingPath(task, options);
  if (!fs.existsSync(briefingPath)) {
    report.add('fail', 'briefing', `${task}.md is missing`,
      `Re-scaffold: node .agents/skills/the-workspace/scripts/task.mjs briefing init ${task}`);
    return null;
  }

  const file = fs.realpathSync(briefingPath);
  const relative = path.relative(fs.realpathSync(taskDir), file);
  const stat = fs.statSync(file);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) || !stat.isFile() || stat.size > 2 * 1024 * 1024) {
    report.add('fail', 'briefing', 'The briefing must be a regular file within the task and no larger than 2 MiB.');
    return null;
  }
  const content = fs.readFileSync(file, 'utf8');
  const { findings } = validateBriefing(content, { task });
  for (const { severity, label, detail, hint } of findings) report.add(severity, label, detail, hint);
  if (findings.some(({ severity, label }) => severity === 'fail' && ['briefing format', 'repositories'].includes(label))) return null;
  return parseTaskMeta(task, content);
}

function checkBriefingRepositories(report, meta, taskDir, worktreeDirs) {
  const local = meta.data.local_repositories ?? [];
  for (const name of [...meta.repos.map((repo) => path.basename(repo)), ...local]) {
    const target = path.join(taskDir, name);
    if (!fs.existsSync(path.join(target, '.git'))) report.add('fail', 'repository', `Declared repository "${name}" is missing or has no Git metadata.`);
  }

  const declaredRepos = new Set([...meta.repos.map((repo) => path.basename(repo)), ...local]);
  for (const worktreeDir of worktreeDirs) {
    const basename = path.basename(worktreeDir);
    if (!declaredRepos.has(basename)) {
      report.add('warn', 'briefing repos', `worktree "${basename}" is not listed in the briefing`,
        'Declare the worktree under repos or local_repositories in the front-matter.');
    }
  }
}

function checkWorktrees(report, worktreeDirs) {
  for (const worktreeDir of worktreeDirs) {
    const basename = path.basename(worktreeDir);

    if (!isGitRepo(worktreeDir)) {
      report.add('fail', 'worktree', `"${basename}" is not a git repository`);
      continue;
    }

    let branch;
    try {
      branch = getWorktreeCurrentBranch(worktreeDir);
    } catch (error) {
      report.add('fail', 'worktree', `"${basename}": ${error.message}`);
      continue;
    }

    if (!branch) {
      report.add(
        'warn',
        'branch',
        `"${basename}" has a detached HEAD`,
        'Inspect this repository before editing; its branch is independent of other repositories.',
      );
    }
  }

}

function checkArtifacts(report, worktreeDirs) {
  const config = loadConfig();
  const linked = config.artifacts?.link ?? [];

  for (const worktreeDir of worktreeDirs) {
    const basename = path.basename(worktreeDir);

    for (const name of linked) {
      const target = path.join(worktreeDir, name);
      let stats;
      try {
        stats = fs.lstatSync(target);
      } catch {
        continue;
      }
      if (stats.isSymbolicLink() && !fs.existsSync(target)) {
        report.add(
          'fail',
          'artifact',
          `"${basename}/${name}" is a broken symlink`,
          'Reinstall dependencies in the canonical clone under repos/.',
        );
      }
    }
  }
}

export function inspectTaskSpace(task, { tasksDir = resolveWorkDir(), briefingOnly = false } = {}) {
  validateTask(task);
  const report = createReport(task);
  const options = { tasksDir };
  const taskDir = resolveTaskDir(task, tasksDir);

  if (!fs.existsSync(taskDir)) {
    report.add('fail', 'task', `directory does not exist: tasks/${task}`);
    return report;
  }

  const meta = inspectBriefing(report, task, taskDir, options);
  if (briefingOnly) return report;

  const spaces = path.join(taskDir, 'worktrees');
  if (fs.existsSync(spaces)) {
    try {
      const entries = fs.readdirSync(spaces, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) throw new Error(`Invalid workspace entry: ${entry.name}`);
        const seen = new Set(); let id = entry.name;
        while (id !== null) {
          if (seen.has(id)) throw new Error(`Workspace ancestry contains a cycle: ${id}`);
          seen.add(id);
          const workspace = readConversationWorkspace({ task, id, tasksDir });
          for (const [name, record] of Object.entries(workspace.repositories ?? {})) {
            if (record.state !== 'ready' || !fs.existsSync(path.join(workspace.directory, name, '.git'))) throw new Error(`Workspace repository needs inspection: ${id}/${name}`);
          }
          id = workspace.parent;
        }
      }
    } catch (error) { report.add('fail', 'conversation workspace', error.message); }
  }

  const entry = findActiveTask(task, tasksDir);
  for (const ancestor of entry?.ancestors ?? []) {
    if (!fs.statSync(path.join(ancestor, 'AGENTS.md'), { throwIfNoEntry: false })?.isFile()) {
      report.add('fail', 'parent instructions', `Missing AGENTS.md: ${ancestor}`);
    }
  }
  if (entry?.ancestors.length && meta?.parent != null) {
    report.add('fail', 'parent', 'A nested task cannot declare parent metadata; its directory defines the parent.');
  }
  const indexPath = taskIndexPath(task, options);
  const worktreeDirs = listWorktreeRepoDirs(taskDir);

  if (!fs.existsSync(indexPath)) {
    report.add(
      'fail',
      'briefing',
      'AGENTS.md is missing',
      `Re-scaffold: node .agents/skills/the-workspace/scripts/task.mjs briefing init ${task}`,
    );
  }
  checkNoClaudeMd(report, task, options);
  checkTaskRelations(report, task, options);

  if (meta) checkBriefingRepositories(report, meta, taskDir, worktreeDirs);
  if (worktreeDirs.length) {
    checkWorktrees(report, worktreeDirs);
    checkArtifacts(report, worktreeDirs);
  }

  return report;
}

function listCandidateTasks(workDir = resolveWorkDir()) {
  if (!fs.existsSync(workDir)) {
    die(`Work directory does not exist: ${workDir}`);
  }

  return [...new Set(discoverActiveTasks(workDir).map(({ id }) => id))].sort();
}

function countBySeverity(reports, severity) {
  return reports.reduce(
    (total, report) =>
      total + report.findings.filter((finding) => finding.severity === severity).length,
    0,
  );
}

function printReport(report) {
  const failures = report.findings.filter((finding) => finding.severity === 'fail');
  const warnings = report.findings.filter((finding) => finding.severity === 'warn');

  if (failures.length === 0 && warnings.length === 0) {
    console.log(`[ok]   ${report.task}`);
    return;
  }

  console.log(`\n${report.task}`);
  for (const finding of [...failures, ...warnings]) {
    const marker = finding.severity === 'fail' ? '[FAIL]' : '[warn]';
    console.log(`  ${marker} ${finding.label}: ${finding.detail}`);
    if (finding.hint) {
      console.log(`         → ${finding.hint}`);
    }
  }
}

export function runDoctor({ tasks = [], json = false, briefingOnly = false } = {}) {
  const targets = tasks.length > 0 ? tasks : listCandidateTasks();

  if (targets.length === 0) {
    die('No task spaces found under tasks/.');
  }

  // One unreadable briefing must not end the sweep over the other task spaces.
  const reports = targets.map((task) => {
    try {
      return inspectTaskSpace(task, { briefingOnly });
    } catch (error) {
      const report = createReport(task);
      report.add('fail', 'briefing', error.message, `Fix ${task}.md, then re-run doctor.`);
      return report;
    }
  });
  const failCount = countBySeverity(reports, 'fail');
  const warnCount = countBySeverity(reports, 'warn');

  if (json) {
    console.log(
      JSON.stringify(
        {
          ok: failCount === 0,
          failCount,
          warnCount,
          tasks: reports.map(({ task, findings }) => ({ task, findings })),
        },
        null,
        2,
      ),
    );
  } else {
    for (const report of reports) {
      printReport(report);
    }
    console.log(
      `\n${targets.length} task space(s) checked — ${failCount} problem(s), ${warnCount} warning(s).`,
    );
  }

  if (failCount > 0) {
    process.exitCode = 1;
  }
}
