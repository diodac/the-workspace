import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

// Only explicit defaults are installed by the standalone installer.
export const recommendations = [
  { source: 'npm:pi-web-access@0.48.0', description: 'Search the web and read pages from Pi.', defaultInstall: true },
  { source: 'npm:@juicesharp/rpiv-ask-user-question@2.16.0', description: 'Answer structured questions with selectable options.', defaultInstall: true },
  { source: 'npm:@juicesharp/rpiv-todo@2.16.0', description: 'Follow task progress in the terminal.', defaultInstall: true },
  { source: 'npm:pi-image-paste@1.0.0', description: 'Paste images into a prompt.', defaultInstall: true },
  { source: 'npm:billion-context@0.1.219', description: 'Compress older context in long sessions.' },
  { source: 'git:github.com/diodac/pi-mcp-adapter@workspace/mcp-apps', description: 'Embed interactive MCP Apps in The Workspace.', defaultInstall: true },
  { source: 'git:github.com/diodac/pi-tidy@workspace-keep-replies', description: 'Fold tool calls while keeping replies visible across queued prompts.' },
];

export function agentDirectory() {
  const override = process.env.PI_CODING_AGENT_DIR;
  return override ? resolve(override === '~' ? homedir() : override.replace(/^~\//, `${homedir()}/`)) : join(homedir(), '.pi', 'agent');
}

function normalize(source) {
  if (!/^(?:git:|https?:\/\/|ssh:\/\/|git@)/.test(source)) return source;
  return 'git:' + source.replace(/^git:/, '').replace(/^(?:https?|ssh):\/\//, '')
    .replace(/^git@([^/:]+)[:/]/, '$1/').replace(/\.git(?=[@#]|$)/, '').replace('#', '@');
}

export function packageName(source) {
  if (source.startsWith('npm:')) return /^npm:((?:@[^/]+\/)?[^@]+)(?:@.+)?$/.exec(source)?.[1];
  // Strip the Git ref first: a branch name may contain slashes.
  const path = normalize(source).replace(/^git:([^/]+\/[^@#]+).*$/, '$1');
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1)?.replace(/\.git$/, '');
}

export async function configuredPackages(agentDir) {
  const content = await readFile(join(agentDir, 'settings.json'), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return '{}';
  });
  const settings = JSON.parse(content);
  if (!settings || typeof settings !== 'object' || Array.isArray(settings) || (settings.packages !== undefined && !Array.isArray(settings.packages))) {
    throw new Error('Pi settings.json must contain an object with an optional packages array.');
  }
  return (settings.packages ?? []).map(entry => {
    const source = typeof entry === 'string' ? entry : entry?.source;
    if (typeof source !== 'string' || !source.trim()) throw new Error('Invalid Pi package source.');
    return normalize(source);
  });
}

export async function piRecommendations(agentDir = agentDirectory()) {
  const sources = await configuredPackages(agentDir);
  // Never send personal source URLs or settings to the renderer.
  return recommendations.map(({ source, description }) => {
    const name = packageName(source);
    const status = sources.includes(source) ? 'configured' : sources.some(item => packageName(item) === name) ? 'alternative' : 'missing';
    return { name, description, source, status, fork: source.startsWith('git:github.com/diodac/') };
  });
}
