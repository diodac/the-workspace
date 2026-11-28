import { copyFile, lstat, mkdir, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const skill = '.agents/skills/the-workspace';
export const cli = `${skill}/scripts`;
const workspaceFiles = [
  ['.nvmrc', '.nvmrc'],
  ['tools/run-with-node.sh', 'tools/run-with-node.sh'],
  ['tools/workspace-template/AGENTS.md', 'AGENTS.md'],
  ['tools/workspace-template/README.md', 'README.md'],
  ['tools/workspace-template/gitignore', '.gitignore'],
  ['tools/workspace-template/settings.json', '.the-workspace/settings.json'],
  ['tools/workspace-template/the-workspace.code-workspace', 'the-workspace.code-workspace'],
  ['.agents/skills/the-workspace-app/SKILL.md', '.agents/skills/the-workspace-app/SKILL.md'],
  ...['SKILL.md', 'references/agents-patterns.md', 'references/close-task.md', 'references/commands.md',
    'references/setup.md', 'references/task-briefing.md', 'scripts/task.mjs', 'scripts/package.json',
    'scripts/package-lock.json', 'scripts/task.config.json'].map(file => [`${skill}/${file}`, `${skill}/${file}`]),
];

export async function copyRegularFile(source, destination) {
  if (!(await lstat(source)).isFile()) throw new Error(`Expected a regular template file: ${source}`);
  await mkdir(dirname(destination), { recursive: true });
  await copyFile(source, destination);
}

export async function copyWorkspaceFiles(source, destination, { keepTemplatePaths = false } = {}) {
  for (const [file, name] of workspaceFiles) {
    await copyRegularFile(join(source, file), join(destination, keepTemplatePaths ? file : name));
  }
  for (const entry of await readdir(join(source, cli, 'lib'), { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.js')) continue;
    const file = join(cli, 'lib', entry.name);
    await copyRegularFile(join(source, file), join(destination, file));
  }
}
