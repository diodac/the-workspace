import { readFile } from 'node:fs/promises';

// Also loaded from disk by the Workspace extension inside Pi.
export function parseIgnoredMcpApps(mcp: unknown): readonly string[] {
  if (mcp === undefined) return [];
  if (mcp === null || typeof mcp !== 'object' || Array.isArray(mcp)) throw new Error('The mcp settings must be an object.');
  const { ignoredApps } = mcp as { ignoredApps?: unknown };
  if (ignoredApps === undefined) return [];
  if (!Array.isArray(ignoredApps) || ignoredApps.some(entry => typeof entry !== 'string' || !/^[^/\s]+\/[^/\s]+$/.test(entry))) {
    throw new Error('mcp.ignoredApps must be a list of exact server/tool names.');
  }
  return ignoredApps;
}

export async function shouldOpenMcpApp(settingsFile: string | undefined, server: string, tool: string): Promise<boolean> {
  if (!settingsFile) return true;
  try {
    const settings = JSON.parse(await readFile(settingsFile, 'utf8'));
    return settings?.version !== 1 || !parseIgnoredMcpApps(settings.mcp).includes(`${server}/${tool}`);
  } catch {
    // Missing or invalid settings must not prevent a tool from opening its UI.
    return true;
  }
}
