/** Machine-readable task metadata lives in YAML front-matter. */
import fs from 'node:fs';
import { taskBriefingPath } from './briefing-markdown.js';
import { parseTaskFrontMatter, writeFrontMatter } from './frontmatter.js';
import { repoBasename, validateTask } from './paths.js';

/** Canonical order so a rewritten front-matter block stays diff-friendly. */
export const META_FIELDS = [
  'group',
  'parent',
  'tags',
  'branch',
  'based_on',
  'pr_base',
  'jira',
  'epic',
  'epic_title',
  'repos',
];

export function orderFields(data) {
  const ordered = {};
  for (const field of META_FIELDS) {
    if (field in data) {
      ordered[field] = data[field];
    }
  }
  for (const [key, value] of Object.entries(data)) {
    if (!(key in ordered)) {
      ordered[key] = value;
    }
  }
  return ordered;
}

function normalizeRepos(value) {
  if (!value) {
    return [];
  }
  return (Array.isArray(value) ? value : [value]).map((item) => String(item).trim());
}

export function readTaskMeta(task, options = {}) {
  const briefingPath = taskBriefingPath(task, options);
  if (!fs.existsSync(briefingPath)) return { source: 'none', task, repos: [], data: {}, content: null };
  return parseTaskMeta(task, fs.readFileSync(briefingPath, 'utf8'));
}

export function parseTaskMeta(task, content) {
  validateTask(task);
  const { data, body } = parseTaskFrontMatter(content);
  const jiraObject = data.jira && typeof data.jira === 'object' && !Array.isArray(data.jira) ? data.jira : null;
  return {
    source: 'front-matter',
    task,
    group: data.group ?? null,
    parent: data.parent ?? null,
    branch: data.branch ?? null,
    basedOn: data.based_on ?? null,
    prBase: data.pr_base ?? null,
    jira: jiraObject ? jiraObject.url ?? null : data.jira ?? null,
    epic: jiraObject?.epic ?? data.epic ?? null,
    epicTitle: jiraObject?.epic_title ?? data.epic_title ?? null,
    initiative: jiraObject?.initiative ?? null,
    repos: normalizeRepos(data.repos),
    data,
    content,
    body,
  };
}

export function buildTaskMeta({ group, basedOn, prBase, jira, epic, epicTitle, repos = [] }) {
  return orderFields({
    group: group ?? null,
    based_on: basedOn ?? null,
    pr_base: prBase ?? null,
    jira: jira ?? null,
    epic: epic ?? null,
    epic_title: epic ? epicTitle ?? null : null,
    repos: [...repos],
  });
}

/** Merge changed metadata into the existing YAML document. */
export function patchTaskMeta(task, patch) {
  const briefingPath = taskBriefingPath(task);
  if (!fs.existsSync(briefingPath)) return false;

  const content = fs.readFileSync(briefingPath, 'utf8');
  const { data } = parseTaskFrontMatter(content);

  // `null` stays in the merged object: writeFrontMatter reads it as "delete this field",
  // while a field it never hears about is left alone (hand-written extras survive).
  const merged = { ...data };
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) {
      merged[key] = value;
    }
  }

  // A name from the previous epic must not label a newly assigned one.
  if (patch.epic !== undefined && patch.epic !== data.epic && patch.epic_title === undefined) {
    merged.epic_title = null;
  }

  fs.writeFileSync(briefingPath, writeFrontMatter(content, orderFields(merged)), 'utf8');
  return true;
}

/** Adds repo paths to `repos:`, preserving order and ignoring duplicates. */
export function addReposToMeta(task, repoPaths) {
  const meta = readTaskMeta(task);
  if (meta.source !== 'front-matter') {
    return false;
  }

  const repos = [...meta.repos];
  let changed = false;
  for (const repoPath of repoPaths) {
    if (!repos.some((existing) => repoBasename(existing) === repoBasename(repoPath))) {
      repos.push(repoPath);
      changed = true;
    }
  }

  if (!changed) {
    return true;
  }
  return patchTaskMeta(task, { repos });
}
