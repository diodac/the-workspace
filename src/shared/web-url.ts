export function webUrl(value: unknown): URL | undefined {
  if (typeof value !== 'string') return;
  try {
    const url = new URL(value);
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) return url;
  } catch { /* Missing or invalid absolute URL. */ }
}

export function githubPullRequest(url: URL) {
  if (url.hostname !== 'github.com') return;
  const match = /^\/[^/]+\/([^/]+)\/pull\/(\d+)(?:\/|$)/.exec(url.pathname);
  return match ? { repository: match[1], number: match[2] } : undefined;
}
