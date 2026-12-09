import { get } from 'node:http';
import { mcpAppEndpoint, type McpApp, type McpAppDisplaySettings } from '../shared/mcp-app';

const probeBudgetMs = 250;
const maxFrameCharacters = 4 * 1024 * 1024;
const maxConcurrentProbes = 16;
const maxTrackedViews = 256;
type Outcome = 'ready' | 'dismissed';

function appOutcome(frame: string): Outcome | undefined {
  const event = /^event: ([\w-]+)$/m.exec(frame)?.[1];
  if (event === 'session-closing' || event === 'session-complete' || event === 'tool-cancelled') return 'dismissed';
  if (event !== 'tool-result') return;
  try {
    const result = JSON.parse(/^data: (.*)$/m.exec(frame)?.[1] ?? '') as { isError?: boolean; _meta?: Record<string, unknown> } | null;
    if (!result || typeof result !== 'object' || Array.isArray(result)) return 'dismissed';
    return result.isError === true || result._meta?.['openai/closeWidget'] === true ? 'dismissed' : 'ready';
  } catch { return 'dismissed'; }
}

// Read the existing host event replay without mounting the app's iframe. A pending
// view gets another short probe on the next snapshot; no SSE connection is left open.
export async function probeMcpAppOutcome(url: string, scope: AbortSignal): Promise<Outcome | undefined> {
  const endpoint = mcpAppEndpoint(url);
  if (!endpoint) return 'dismissed';
  if (scope.aborted) return;
  const signal = AbortSignal.any([scope, AbortSignal.timeout(probeBudgetMs)]);
  return new Promise(resolve => {
    let done = false;
    function finish(outcome?: Outcome) {
      if (done) return;
      done = true;
      request.destroy();
      resolve(outcome);
    }
    const request = get({ hostname: '127.0.0.1', port: endpoint.port, path: `/events?session=${endpoint.token}`,
      agent: false, signal, headers: { Accept: 'text/event-stream' } }, response => {
      response.on('error', () => finish());
      response.on('end', () => finish());
      response.on('close', () => finish());
      if (response.statusCode !== 200 || !/^text\/event-stream(?:;|$)/i.test(response.headers['content-type'] ?? '')) {
        finish();
        return;
      }
      let buffer = '';
      response.setEncoding('utf8');
      response.on('data', (text: string) => {
        buffer += text;
        let divider: number;
        while ((divider = buffer.indexOf('\n\n')) !== -1) {
          if (divider > maxFrameCharacters) { finish(); return; }
          const outcome = appOutcome(buffer.slice(0, divider));
          if (outcome) { finish(outcome); return; }
          buffer = buffer.slice(divider + 2);
        }
        if (buffer.length > maxFrameCharacters) finish();
      });
    });
    request.on('error', () => finish());
  });
}

type View = { mode: 'show' | 'ignore' | 'defer'; outcome?: Outcome; pending?: Promise<void> };

export function createMcpAppPresentation(probe = probeMcpAppOutcome) {
  const scope = new AbortController();
  const views = new Map<string, View>();
  let probes = 0;

  return {
    async visible(apps: McpApp[], settings: McpAppDisplaySettings | undefined, closeView: (id: string) => Promise<void>): Promise<McpApp[]> {
      if (scope.signal.aborted) return [];
      const visible = await Promise.all(apps.map(async app => {
        const key = `${app.id}:${app.url}`;
        let view = views.get(key);
        if (view) {
          views.delete(key);
        } else {
          const name = `${app.server}/${app.tool}`;
          view = { mode: settings?.ignoredApps.includes(name) ? 'ignore' : settings?.deferredApps.includes(name) ? 'defer' : 'show' };
          if (view.mode === 'ignore') void closeView(app.id).catch(() => {});
          if (views.size >= maxTrackedViews) views.delete(views.keys().next().value!);
        }
        views.set(key, view);
        if (view.mode === 'show') return true;
        if (view.mode === 'ignore') return false;
        if (!view.outcome && !view.pending && probes < maxConcurrentProbes) {
          const tracked = view;
          probes++;
          tracked.pending = probe(app.url, scope.signal).then(result => { tracked.outcome = result; }, () => {}).finally(() => {
            probes--;
            tracked.pending = undefined;
          });
        }
        await view.pending;
        return view.outcome === 'ready';
      }));
      return scope.signal.aborted ? [] : apps.filter((_, index) => visible[index]);
    },
    close() { scope.abort(); views.clear(); },
  };
}
