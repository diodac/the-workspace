import { jiraBrowseIssueKey } from '../../shared/jira-links';
import { githubPullRequest, webUrl } from '../../shared/web-url';

type CardLink = { href: string; label: string; brand?: 'github' | 'jira'; accessibleLabel?: string };

export function canvasNodeLink(value: unknown): CardLink | undefined {
  const url = webUrl(value);
  if (!url) return;
  const { href } = url;
  const pr = githubPullRequest(url);
  if (pr) return { href, label: `#${pr.number}`, brand: 'github', accessibleLabel: `GitHub pull request #${pr.number}` };
  const issue = url.hostname.endsWith('.atlassian.net') ? jiraBrowseIssueKey(url) : undefined;
  if (issue) return { href, label: issue, brand: 'jira', accessibleLabel: `Jira issue ${issue}` };
  return { href, label: href };
}
