import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { briefingHeadings } from './briefing-markdown.js';
import { parseTaskFrontMatter } from './frontmatter.js';
import { taskLocation } from './task-lifecycle.js';
import { withWorkspaceLock } from './conversation-workspaces.js';

const header = '# Journal\n\n';

export function journalPath(directory) {
  // The task named "journal" already owns journal.md as its briefing.
  return path.join(directory, path.basename(directory).toLowerCase() === 'journal' ? 'task-journal.md' : 'journal.md');
}

function entry(message) {
  if (!message?.trim() || /[\r\n\u2028\u2029]/.test(message)) throw new Error('Provide one non-empty line for the journal.');
  return `- ${new Date().toISOString().slice(0, 10)} — ${message.trim()}\n`;
}

export function initialJournal(message = 'Task created.') {
  return header + entry(message);
}

function regularFile(file) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error(`Expected a regular, unlinked file: ${file}`);
  return stat;
}

function readJournal(file) {
  if (!regularFile(file)) return '';
  const text = fs.readFileSync(file, 'utf8');
  if (!text.startsWith(header)) throw new Error(`Unrecognized journal; refusing to modify ${file}`);
  return text;
}

// Lifecycle callers already hold the task lock or own a newly created directory.
export function appendJournal(directory, message) {
  const file = journalPath(directory);
  const current = readJournal(file);
  if (!current) fs.writeFileSync(file, initialJournal(message), { flag: 'wx' });
  else fs.appendFileSync(file, (current.endsWith('\n') ? '' : '\n') + entry(message));
}

function replace(file, content) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, content, { flag: 'wx', mode: regularFile(file)?.mode ?? 0o600 });
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
}

export function updateJournal(task, { message, migrate = false, dryRun = false }) {
  const loc = taskLocation(task);
  if (loc.archived) throw new Error('Restore the task before updating its journal.');
  const file = journalPath(loc.directory);
  const briefing = path.join(loc.directory, `${task}.md`);
  const run = () => {
    if (!regularFile(briefing)) throw new Error(`Missing briefing: ${briefing}`);
    const result = { task, journalPath: file, dryRun, changed: true };
    if (!migrate) {
      if (dryRun) { readJournal(file); entry(message); }
      else appendJournal(loc.directory, message);
      return result;
    }
    const source = fs.readFileSync(briefing, 'utf8');
    const { body } = parseTaskFrontMatter(source);
    const headings = briefingHeadings(body);
    const logs = headings.filter(h => h.level === 2 && h.title === 'Session log');
    if (logs.length > 1) throw new Error('Resolve duplicate Session log sections first.');
    if (!logs.length) return { ...result, changed: false };
    const [log] = logs;
    const end = headings[headings.indexOf(log) + 1]?.start ?? body.length;
    const history = body.slice(log.end, end).replace(/^(?:\r?\n)+/, '');
    const prefix = header + history + (history && !history.endsWith('\n') ? '\n' : '');
    const current = readJournal(file);
    // Publish history first. A retry after interruption must not duplicate it.
    if (!dryRun) {
      if (!current.startsWith(prefix)) replace(file, prefix + current.slice(header.length));
      if (fs.readFileSync(briefing, 'utf8') !== source) throw new Error('Briefing changed during migration; review both files.');
      replace(briefing, source.slice(0, source.length - body.length + log.start) + body.slice(end));
    }
    return result;
  };
  return dryRun ? run() : withWorkspaceLock(loc, run);
}
