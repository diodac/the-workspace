import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const skill = '.agents/skills/the-workspace';
export const cli = `${skill}/scripts`;
export const receipt = '.the-workspace/managed-files.json';
const initialFiles = [
  ['.nvmrc', '.nvmrc'],
  ['tools/workspace-template/AGENTS.md', 'AGENTS.md'],
  ['tools/workspace-template/README.md', 'README.md'],
  ['tools/workspace-template/gitignore', '.gitignore'],
  ['tools/workspace-template/settings.json', '.the-workspace/settings.json'],
  ['tools/workspace-template/the-workspace.code-workspace', 'the-workspace.code-workspace'],
];

// Only these groups are updated. Never distribute arbitrary local skill directories.
export function managedGroups() {
  const lib = ['add', 'archive', 'artifacts', 'briefing-markdown', 'briefing-validation', 'briefing', 'catalog',
    'compose', 'conversation-workspaces', 'create', 'doctor', 'errors', 'frontmatter', 'git', 'journal', 'launch',
    'new', 'paths', 'remove', 'repository-state', 'task-group', 'task-lifecycle', 'task-meta', 'task-relations',
    'task-tags', 'workspace', 'worktrees'].map(name => `scripts/lib/${name}.js`);
  const skills = {
    'the-workspace': ['SKILL.md', 'references/agents-patterns.md', 'references/close-task.md', 'references/commands.md',
      'references/setup.md', 'references/task-briefing.md', 'scripts/task.mjs', 'scripts/package.json',
      'scripts/package-lock.json', ...lib],
    'the-workspace-app': ['SKILL.md'],
    'workspace-canvas': ['SKILL.md', 'canvas.sh'],
    'service-discovery': ['SKILL.md', 'examples.md'],
    'multi-agent-orchestration': ['SKILL.md', 'references/operating-model.md', 'references/delegation.md',
      'references/verification.md', 'references/decision-making.md', 'references/workspace.md',
      'templates/project-briefing.md', 'templates/assignment.md', 'templates/agent-report.md'],
  };
  return { tools: ['tools/run-with-node.sh'], ...Object.fromEntries(Object.entries(skills).map(([name, files]) =>
    [name, files.map(file => `.agents/skills/${name}/${file}`)])) };
}

export async function digest(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex');
}

export function serializeReceipt(files) {
  return JSON.stringify({ version: 1, files }, null, 2) + '\n';
}

export async function copyRegularFile(source, destination) {
  if (!(await lstat(source)).isFile()) throw new Error(`Expected a regular template file: ${source}`);
  await mkdir(dirname(destination), { recursive: true });
  await copyFile(source, destination);
}

export async function copyWorkspaceFiles(source, destination, { keepTemplatePaths = false } = {}) {
  for (const [file, name] of initialFiles) {
    await copyRegularFile(join(source, file), join(destination, keepTemplatePaths ? file : name));
  }
  const files = {};
  for (const file of Object.values(managedGroups()).flat()) {
    const target = join(destination, file);
    await copyRegularFile(join(source, file), target);
    if (!keepTemplatePaths) files[file] = await digest(target);
  }
  // Never package a workspace owner's task configuration.
  const defaults = { artifacts: { link: [], copy: [] } };
  await writeFile(join(destination, cli, 'task.config.json'), JSON.stringify(defaults, null, 2) + '\n');
  if (!keepTemplatePaths) await writeFile(join(destination, receipt), serializeReceipt(files));
}
