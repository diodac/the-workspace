import fs from 'node:fs';
import path from 'node:path';
import { parse, stringify } from 'comment-json';
import { normalizeRepoPath, repoBasename } from './paths.js';

const REPOS_CWD_PATTERN = /\$\{workspaceFolder\}\/repos\/(.+)$/;
/** Named multi-root folder for the hub (see the-workspace.code-workspace). */
const HUB_WORKSPACE_FOLDER = 'the-workspace';

function logAction(dryRun, message) {
  console.log(dryRun ? `[dry-run] ${message}` : message);
}

function extractRepoPathFromCwd(cwd) {
  if (typeof cwd !== 'string') {
    return null;
  }
  const match = cwd.match(REPOS_CWD_PATTERN);
  if (!match) {
    return null;
  }
  return normalizeRepoPath(match[1]);
}

function rewriteCwd(cwd) {
  const match = cwd.match(REPOS_CWD_PATTERN);
  if (!match) {
    return cwd;
  }
  const basename = repoBasename(match[1]);
  return `\${workspaceFolder}/${basename}`;
}

function qualifyConfigRef(configName, localNames, taskFolderName) {
  return {
    folder: localNames.has(configName) ? taskFolderName : HUB_WORKSPACE_FOLDER,
    name: configName,
  };
}

function rewriteCompounds(sourceCompounds, localNames, taskFolderName, { compounds, stopAll } = {}) {
  const hubConfigName = ref => typeof ref === 'string' ? ref : ref?.folder === HUB_WORKSPACE_FOLDER ? ref.name : undefined;
  return (sourceCompounds ?? []).flatMap(compound => {
    const refs = compound.configurations ?? [];
    const selected = compounds ? compounds.includes(compound.name) : refs.some(ref => localNames.has(hubConfigName(ref)));
    if (!selected) return [];
    return [{ ...compound, ...(stopAll === undefined ? {} : { stopAll }), configurations: refs.map(ref => {
      const name = hubConfigName(ref);
      return name === undefined ? ref : qualifyConfigRef(name, localNames, taskFolderName);
    }) }];
  });
}

/**
 * Task launch.json:
 * - configurations: only repos in this task (cwd rewritten to the worktree)
 * - compounds: copy explicitly selected groups or those using a local config, qualifying
 *   refs to distinguish the task folder from the root in a multi-root workspace
 */
export function filterAndRewriteLaunchConfig(
  sourceLaunchPath,
  repoPaths,
  outputPath,
  dryRun = false,
  { taskFolderName, launchOptions } = {},
) {
  if (!taskFolderName) {
    throw new Error('filterAndRewriteLaunchConfig requires taskFolderName (multi-root folder name).');
  }

  const raw = fs.readFileSync(sourceLaunchPath, 'utf8');
  const launch = parse(raw);

  const repoSet = new Set(repoPaths.map(normalizeRepoPath));
  const configurations = (launch.configurations ?? []).filter((config) => {
    const repoPath = extractRepoPathFromCwd(config.cwd);
    return repoPath && repoSet.has(repoPath);
  });

  const rewritten = configurations.map((config) => ({
    ...config,
    cwd: rewriteCwd(config.cwd),
  }));

  if (rewritten.length === 0) {
    console.warn(
      `Warning: no launch configurations matched the selected repos in ${sourceLaunchPath}.`,
    );
  }

  const output = {
    version: launch.version ?? '0.2.0',
    configurations: rewritten,
  };

  const localNames = new Set(rewritten.map((config) => config.name));
  const compounds = rewriteCompounds(launch.compounds, localNames, taskFolderName, launchOptions);
  if (compounds.length) output.compounds = compounds;

  const content = `${stringify(output, null, 4)}\n`;
  const compoundNote = compounds.length ? ` and ${compounds.length} compound(s)` : '';
  logAction(
    dryRun,
    `Write launch.json with ${rewritten.length} configuration(s)${compoundNote}: ${outputPath}`,
  );

  if (!dryRun) {
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, content, 'utf8');
  }

  return rewritten.length;
}
