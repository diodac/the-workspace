import fs from 'node:fs';
import path from 'node:path';
import { listSubmodulePaths } from './git.js';

function logAction(dryRun, message) {
  console.log(dryRun ? `[dry-run] ${message}` : message);
}

function ensureParentDir(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

function linkArtifact(sourceRepo, targetRepo, name, dryRun) {
  const sourcePath = path.join(sourceRepo, name);
  const targetPath = path.join(targetRepo, name);

  if (!fs.existsSync(sourcePath)) {
    return;
  }

  if (fs.existsSync(targetPath)) {
    logAction(dryRun, `Skip existing ${path.relative(targetRepo, targetPath)}`);
    return;
  }

  const relativeSource = path.relative(path.dirname(targetPath), sourcePath);
  logAction(
    dryRun,
    `Link ${path.relative(targetRepo, targetPath)} -> ${relativeSource}`,
  );

  if (!dryRun) {
    ensureParentDir(targetPath);
    fs.symlinkSync(relativeSource, targetPath);
  }
}

function copyArtifact(sourceRepo, targetRepo, name, dryRun) {
  const sourcePath = path.join(sourceRepo, name);
  const targetPath = path.join(targetRepo, name);

  if (!fs.existsSync(sourcePath)) {
    return;
  }

  if (fs.existsSync(targetPath)) {
    logAction(dryRun, `Skip existing ${path.relative(targetRepo, targetPath)}`);
    return;
  }

  logAction(
    dryRun,
    `Copy ${path.relative(targetRepo, targetPath)} from source repo`,
  );

  if (!dryRun) {
    ensureParentDir(targetPath);
    fs.copyFileSync(sourcePath, targetPath);
  }
}

function applyArtifactsInTree(sourceRoot, targetRoot, artifacts, dryRun) {
  for (const name of artifacts.link ?? []) {
    linkArtifact(sourceRoot, targetRoot, name, dryRun);
  }

  for (const name of artifacts.copy ?? []) {
    copyArtifact(sourceRoot, targetRoot, name, dryRun);
  }

  const submodulePaths = listSubmodulePaths(targetRoot);
  for (const submodulePath of submodulePaths) {
    const sourceSubmodule = path.join(sourceRoot, submodulePath);
    const targetSubmodule = path.join(targetRoot, submodulePath);
    if (!fs.existsSync(targetSubmodule)) {
      continue;
    }
    applyArtifactsInTree(sourceSubmodule, targetSubmodule, artifacts, dryRun);
  }
}

export function applyArtifacts(sourceRepo, targetRepo, config, dryRun = false) {
  const artifacts = config.artifacts ?? { link: [], copy: [] };
  applyArtifactsInTree(sourceRepo, targetRepo, artifacts, dryRun);
}
