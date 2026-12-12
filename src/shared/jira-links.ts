import { webUrl } from './web-url';

export type JiraLink = { kind: 'Task' | 'Epic' | 'Initiative'; href: string; label: string };

export function jiraBrowseIssueKey(url: URL): string | undefined {
  return /^\/browse\/([A-Z][A-Z0-9]*-\d+)\/?$/i.exec(url.pathname)?.[1].toUpperCase();
}

export function jiraLinks(record: Record<string, unknown>): JiraLink[] {
  return ([['Task', 'jira'], ['Epic', 'epic'], ['Initiative', 'initiative']] as const).flatMap(([kind, field]) => {
    const url = webUrl(record[field]);
    return url ? [{ kind, href: url.href, label: url.pathname.match(/\/([A-Z][A-Z0-9]*-\d+)\/?$/)?.[1] ?? url.hostname }] : [];
  });
}
