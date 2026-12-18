import { briefingHeadings } from './briefing-markdown.js';
import { parseTaskFrontMatter } from './frontmatter.js';
import { resolveTaskGroup } from './task-group.js';
import { parentId } from './task-relations.js';
import { normalizeTaskTags } from './task-tags.js';

const BODY_WORD_BUDGET = 800;
const LOG_ENTRY_WORD_BUDGET = 60;
const words = (text) => text.match(/\S+/g)?.length ?? 0;
const sectionText = (heading) => heading.body.replace(/^\r?\n/, '');

export function isPlaceholder(body) {
  const lines = (body ?? '').replace(/<!--.*?-->/gs, '').split('\n').map((line) => line.trim()).filter(Boolean);
  return lines.every((line) => /^(?:-\s*(?:\[[ x]\]\s*)?)?[—–-]$/.test(line));
}

function markdownSections(body) {
  const headings = briefingHeadings(body);
  return headings.map((heading, index) => ({
    ...heading,
    next: headings[index + 1]?.start ?? body.length,
    body: body.slice(heading.end, headings[index + 1]?.start ?? body.length),
  }));
}

function checkMetadata(data, add) {
  const fieldText = (value, field) => {
    if (value != null && typeof value !== 'string') add('fail', field, `Invalid ${field}: expected a string.`);
  };
  for (const key of ['branch', 'based_on', 'pr_base', 'epic', 'epic_title']) fieldText(data[key], key);
  if (data.jira && typeof data.jira === 'object' && !Array.isArray(data.jira)) {
    for (const key of ['url', 'issue_id', 'epic', 'epic_title', 'initiative', 'initiative_title']) fieldText(data.jira[key], `jira.${key}`);
  } else {
    fieldText(data.jira, 'jira');
  }
  const isPath = (value) => typeof value === 'string' && value.trim() === value && !/[\\\u0000-\u001f]/.test(value) &&
    !/^[A-Za-z]:/.test(value) && value.split('/').every((part) => part && part !== '.' && part !== '..');
  for (const [field, test, hint] of [
    ['repos', isPath, 'paths relative to repos/'],
    ['local_repositories', (value) => isPath(value) && !value.includes('/') && !value.includes('..'), 'repository directory names'],
  ]) {
    if (data[field] != null && (!Array.isArray(data[field]) || !data[field].every(test))) {
      add('fail', 'repositories', `${field} must be a list of ${hint}.`);
    }
  }
  try { normalizeTaskTags(data.tags); } catch (error) { add('fail', 'tags', error.message); }
  try { parentId(data.parent); } catch (error) { add('fail', 'parent', error.message); }
  try {
    if (!resolveTaskGroup({ group: data.group, data }) && data.group?.includes('$')) {
      add('warn', 'group', 'Group references a missing or empty front-matter field; the task is ungrouped.');
    }
  } catch (error) { add('fail', 'group', error.message); }
}

function logHistory(section) {
  return section ? sectionText(section).replace(/\r\n/g, '\n').replace(/(?:\n[ \t]*)+$/, '') : '';
}

/** Validate text without reading Git, the filesystem, or external services. */
export function validateBriefing(content, { previousContent, task } = {}) {
  const findings = [];
  const add = (severity, label, detail, hint) => findings.push({ severity, label, detail, ...(hint ? { hint } : {}) });
  const result = () => ({ ok: findings.every(({ severity }) => severity !== 'fail'), findings });
  let parsed;
  try { parsed = parseTaskFrontMatter(content); }
  catch (error) { add('fail', 'briefing format', error.message); return result(); }
  checkMetadata(parsed.data, add);

  const headings = markdownSections(parsed.body);
  const titles = headings.filter(({ level }) => level === 1);
  if (titles.length !== 1) add('fail', 'briefing title', 'The briefing needs exactly one H1 title.');
  else if (titles[0].title === task) add('warn', 'briefing title', 'The title is still the task ID.', 'Use a short title describing the task.');

  const goals = headings.filter(({ level, title }) => level === 2 && title === 'Goal');
  if (goals.length > 1) add('fail', 'goal', 'The briefing has more than one Goal section.');
  else if (!goals.length || isPlaceholder(goals[0].body)) add('fail', 'goal', 'The task needs a non-empty Goal.', 'Record the purpose of this task.');

  const logs = headings.filter(({ level, title }) => level === 2 && title === 'Session log');
  const log = logs[0];
  if (logs.length > 1) add('fail', 'session log', 'The briefing has more than one Session log section.');
  else if (log && isPlaceholder(log.body)) add('warn', 'session log', 'Session log is empty.');
  else if (log && log.body.split(/\n(?=- )/).some((entry) => words(entry) > LOG_ENTRY_WORD_BUDGET)) {
    add('warn', 'session log', 'A Session log entry is long.', 'Use one short dated sentence and link to details.');
  }

  const wordCount = words(log ? parsed.body.slice(0, log.start) + '\n' + parsed.body.slice(log.next) : parsed.body);
  if (wordCount > BODY_WORD_BUDGET) {
    add('warn', 'briefing size', `The briefing is about ${wordCount} words outside YAML and Session log (budget: ${BODY_WORD_BUDGET}).`, 'Link to detailed notes instead of duplicating them.');
  }

  if (previousContent !== undefined) {
    let previous;
    try { previous = markdownSections(parseTaskFrontMatter(previousContent).body); }
    catch (error) { add('fail', 'session log', `Cannot verify the previous briefing: ${error.message}`); return result(); }
    const history = previous.filter(({ level, title }) => level === 2 && title === 'Session log');
    if (history.length > 1) add('fail', 'session log', 'Cannot verify append-only history: the previous briefing has multiple Session log sections.');
    else if (history[0] && !isPlaceholder(history[0].body)) {
      const oldLog = logHistory(history[0]);
      const newLog = logHistory(log);
      if (newLog !== oldLog && !newLog.startsWith(`${oldLog}\n`)) {
        add('fail', 'session log', 'Keep previous Session log entries unchanged and append after them.');
      }
    }
  }
  return result();
}
