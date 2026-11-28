/** Markdown helpers for task briefings. */
import path from 'node:path';
import { resolveTaskDir, validateTask } from './paths.js';

export function taskBriefingPath(task, { tasksDir } = {}) {
  validateTask(task);
  return path.join(resolveTaskDir(task, tasksDir), `${task}.md`);
}

export function taskIndexPath(task, { tasksDir } = {}) {
  validateTask(task);
  return path.join(resolveTaskDir(task, tasksDir), 'AGENTS.md');
}

export function taskClaudeMdPath(task, { tasksDir } = {}) {
  validateTask(task);
  return path.join(resolveTaskDir(task, tasksDir), 'CLAUDE.md');
}

/** Top-level ATX headings outside fenced code, with offsets into the input. */
export function briefingHeadings(content) {
  const headings = [];
  let fence = null;
  let offset = 0;
  for (const line of content.split('\n')) {
    const text = line.replace(/\r$/, '');
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(text);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = null;
    } else if (marker) {
      fence = marker[1];
    } else {
      const heading = /^(#{1,2})[ \t]+(.+)$/.exec(text);
      const title = heading?.[2].replace(/(^|[ \t]+)#+[ \t]*$/, '').trim();
      if (title) headings.push({ level: heading[1].length, title, start: offset, end: offset + text.length });
    }
    offset += line.length + 1;
  }
  return headings;
}

export function briefingTitle(content) {
  return briefingHeadings(content).find(({ level }) => level === 1)?.title ?? null;
}

/** Append without reordering other sections or treating code examples as headings. */
export function insertAtSectionEnd(content, heading, entry) {
  const headings = briefingHeadings(content);
  const index = headings.findIndex(({ level, title }) => level === 2 && title === heading);
  const newline = content.includes('\r\n') ? '\r\n' : '\n';
  if (index < 0) {
    const separator = content.endsWith('\n') ? '' : newline;
    return `${content}${separator}${newline}## ${heading}${newline}${newline}${entry}${newline}`;
  }

  const bodyStart = headings[index].end;
  const bodyEnd = headings[index + 1]?.start ?? content.length;
  const body = content.slice(bodyStart, bodyEnd).replace(/(?:\r?\n[ \t]*)+$/, '');
  const separator = body.trim() ? newline : newline.repeat(2);
  return `${content.slice(0, bodyStart)}${body}${separator}${entry}${newline}${bodyEnd < content.length ? newline : ''}${content.slice(bodyEnd)}`;
}
