export type JiraSettings = { site: string; email: string; tokenType: 'scoped' | 'unscoped' };
export type JiraCredentials = JiraSettings & { apiToken: string };

export function parseJiraCredentials(value: unknown): JiraCredentials {
  if (!value || typeof value !== 'object') throw new Error('Enter Jira connection details.');
  const { site, email, tokenType = 'scoped', apiToken } = value as Record<string, unknown>;
  if (typeof site !== 'string' || site.length > 265 || !/^https:\/\/[a-z0-9][a-z0-9-]*\.atlassian\.net\/?$/i.test(site.trim())) {
    throw new Error('Enter a Jira Cloud URL, such as https://your-site.atlassian.net.');
  }
  if (typeof email !== 'string' || email.length > 320 || !/^[^\s:@]+@[^\s:@]+$/.test(email.trim())) throw new Error('Enter your Atlassian account email.');
  if (typeof apiToken !== 'string' || apiToken.length > 4096 || !/^\S+$/.test(apiToken.trim())) throw new Error('Enter an Atlassian API token.');
  if (tokenType !== 'scoped' && tokenType !== 'unscoped') throw new Error('Select an Atlassian API token type.');
  return { site: new URL(site.trim()).origin, email: email.trim(), apiToken: apiToken.trim(), tokenType };
}

export function publicJiraSettings({ site, email, tokenType }: JiraCredentials): JiraSettings {
  return { site, email, tokenType };
}
