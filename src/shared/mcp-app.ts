export type McpApp = { id: string; url: string; server: string; tool: string };

export const isMcpAppId = (value: unknown): value is string => typeof value === 'string' && value.length === 36 && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);

export function readMcpApps(input: unknown): McpApp[] {
  if (!Array.isArray(input) || input.length > 12) return [];
  const seen = new Set<string>();
  return input.flatMap((entry: McpApp) => {
    if (!entry || !isMcpAppId(entry.id) || seen.has(entry.id)
      || typeof entry.server !== 'string' || entry.server.length < 1 || entry.server.length > 128
      || typeof entry.tool !== 'string' || entry.tool.length < 1 || entry.tool.length > 256
      || typeof entry.url !== 'string') return [];
    const link = /^http:\/\/localhost:([1-9][0-9]{0,4})\/\?session=([a-f0-9-]+)$/.exec(entry.url);
    if (!link || link[0] !== entry.url || Number(link[1]) > 65535 || !isMcpAppId(link[2])) return [];
    seen.add(entry.id);
    return [{ id: entry.id, url: entry.url, server: entry.server, tool: entry.tool }];
  });
}
