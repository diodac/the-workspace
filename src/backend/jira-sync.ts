import type { JiraSyncUpdate, TaskSummary } from '../shared/desktop-api';
import type { JiraCredentials } from '../shared/jira-config';
import { jiraBrowseIssueKey } from '../shared/jira-links';
import type { JiraSyncStatus } from '../shared/runtime-status';
import { webUrl } from '../shared/web-url';
import type { TagEdits, WorkspaceReader } from './workspace-cli';

const interval = 5 * 60_000;
const prefix = 'status:';

type JiraRequest = (url: string, options: RequestInit) => Promise<Response>;
type JiraStatusWriter = (taskId: string, reconcile: () => Promise<TagEdits | undefined>) => Promise<string[] | undefined>;

function issueKey(task: TaskSummary, site: string): string | undefined {
  const link = task.jiraLinks?.find(({ kind }) => kind === 'Task');
  if (task.archived || task.error !== null || !link) return;
  const url = webUrl(link.href);
  if (url?.origin === site) return jiraBrowseIssueKey(url);
}

function statusEdit(tags: string[], status: string): TagEdits | undefined {
  const tag = `${prefix}${status}`;
  const remove = tags.filter(current => current.startsWith(prefix) && current !== tag);
  const add = tags.includes(tag) ? [] : [tag];
  if (add.length || remove.length) return { add, remove };
}

class JiraRequestError extends Error {
  constructor(message: string, readonly stop = false, readonly retryAfter = 0) { super(message); }
}

async function discoverCloudId(site: string, signal: AbortSignal, request: JiraRequest): Promise<string> {
  const message = 'Could not look up the Jira Cloud ID. Check the site URL and try again.';
  const response = await request(`${site}/_edge/tenant_info`, {
    headers: { accept: 'application/json' }, credentials: 'omit', redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  }).catch(() => { throw new Error(message); });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw new Error(message);
  }
  const body: { cloudId?: unknown } | null = await response.json().catch(() => null);
  const cloudId = body?.cloudId;
  if (typeof cloudId !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(cloudId)) throw new Error(message);
  return cloudId;
}

async function fetchStatus(config: JiraCredentials, base: string, key: string, signal: AbortSignal, request: JiraRequest): Promise<string> {
  const authorization = `Basic ${Buffer.from(`${config.email}:${config.apiToken}`).toString('base64')}`;
  const response = await request(`${base}/rest/api/3/issue/${key}?fields=status`, {
    headers: { accept: 'application/json', authorization }, redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  }).catch(() => { throw new JiraRequestError('Could not reach Jira.', true); });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    const retry = response.headers.get('retry-after');
    const retryAfter = retry ? (/^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()) : 0;
    throw new JiraRequestError(`${key}: Jira returned HTTP ${response.status}.`, response.status === 401 || response.status === 429 || response.status >= 500,
      response.status === 429 && Number.isFinite(retryAfter) ? retryAfter : 0);
  }
  const body: { fields?: { status?: { name?: unknown } } } | null = await response.json().catch(() => null);
  const name = body?.fields?.status?.name;
  if (typeof name !== 'string' || !name.trim() || /[\u0000-\u001f\u007f\u2028\u2029]/.test(name)) {
    throw new JiraRequestError(`${key}: Jira did not return a valid status.`);
  }
  return name.trim();
}

export function createJiraSync({ root, readCredentials, workspace, writeStatus, publish, request = fetch, delay = interval }: {
  root: string; readCredentials: () => Promise<JiraCredentials | undefined>; workspace: WorkspaceReader; writeStatus: JiraStatusWriter;
  publish: (update: JiraSyncUpdate) => void; request?: JiraRequest; delay?: number;
}) {
  const controller = new AbortController();
  const { signal } = controller;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: Promise<void> | undefined;
  let retryAfter = 0;
  let tenant: { site: string; cloudId: string } | undefined;
  const emptyResult = () => ({ issuesFound: 0, issuesChecked: 0, tasksUpdated: 0, errors: [] as string[] });
  let status: JiraSyncStatus = { root, state: 'checking', ...emptyResult(), lastCheck: null, lastSuccess: null, nextCheck: null, retryNotBefore: null };
  const report = () => publish({ root, kind: 'status', status });

  async function sync(result: ReturnType<typeof emptyResult>) {
    const config = await readCredentials();
    if (!config) return false;
    if (signal.aborted) return true;
    const { tasks } = await workspace.listTasks(root).catch(() => { throw new Error('Could not read the workspace task list.'); });
    const byIssue = new Map<string, TaskSummary[]>();
    for (const task of tasks) {
      const key = issueKey(task, config.site);
      if (key) {
        const matches = byIssue.get(key) ?? [];
        matches.push(task);
        byIssue.set(key, matches);
      }
    }
    result.issuesFound = byIssue.size;
    if (signal.aborted || !byIssue.size) return true;
    let base = config.site;
    if (config.tokenType === 'scoped') {
      if (tenant?.site !== config.site) tenant = { site: config.site, cloudId: await discoverCloudId(config.site, signal, request) };
      base = `https://api.atlassian.com/ex/jira/${tenant.cloudId}`;
    }
    for (const [key, matches] of byIssue) {
      if (signal.aborted) return true;
      let status: string;
      try { status = await fetchStatus(config, base, key, signal, request); }
      catch (error) {
        if (!(error instanceof JiraRequestError)) throw error;
        result.errors.push(error.message);
        if (error.stop) { retryAfter = error.retryAfter; break; }
        continue;
      }
      result.issuesChecked++;
      for (const task of matches) {
        if (signal.aborted) return true;
        if (!statusEdit(task.tags, status)) continue;
        try {
          const tags = await writeStatus(task.id, async () => {
            if (signal.aborted) return;
            // The briefing may have been edited or relinked while Jira was answering.
            const current = await workspace.readTask(root, task.id);
            if (!signal.aborted && issueKey(current, config.site) === key) return statusEdit(current.tags, status);
          });
          if (!signal.aborted && tags) {
            result.tasksUpdated++;
            publish({ root, kind: 'tags', id: task.id, tags });
          }
        } catch { result.errors.push(`${task.id}: Could not update the status tag.`); }
      }
    }
    return true;
  }

  function refresh(): Promise<void> {
    if (signal.aborted || (status.retryNotBefore ?? 0) > Date.now()) return Promise.resolve();
    if (pending) return pending;
    clearTimeout(timer);
    retryAfter = 0;
    const result = emptyResult();
    status = { ...status, state: 'checking', nextCheck: null, retryNotBefore: null };
    const cycle = sync(result).catch((error: unknown) => {
      result.errors.push(error instanceof Error ? error.message : 'Could not synchronize Jira status tags.');
      return true;
    }).then((configured) => {
      pending = undefined;
      if (signal.aborted) return;
      const now = Date.now();
      const wait = Math.min(2_147_483_647, Math.max(delay, retryAfter));
      const state = !configured ? 'not-configured' : result.errors.length ? 'error' : 'ready';
      status = { root, state, ...result, lastCheck: configured ? now : null,
        lastSuccess: state === 'ready' && result.issuesFound > 0 ? now : status.lastSuccess,
        nextCheck: configured ? now + wait : null,
        retryNotBefore: retryAfter > 0 ? now + Math.min(wait, retryAfter) : null };
      if (configured) timer = setTimeout(refresh, wait).unref();
      report();
    });
    pending = cycle;
    report();
    return cycle;
  }

  return { refresh, snapshot: () => status, close() { controller.abort(); clearTimeout(timer); } };
}
