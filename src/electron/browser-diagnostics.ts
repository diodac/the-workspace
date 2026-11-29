import { setTimeout as delay } from 'node:timers/promises';
import type { WebContents } from 'electron';
import { browserUrl, isLocalBrowserUrl, type BrowserToolReply } from '../shared/browser';

export const browserDiagnosticsWindowMs = 2_000;
const setupLimitMs = 1_000;
const verificationLimitMs = 500;
const requestStartLimit = 1_024;
const requestLimit = 128;
const failureLimit = 32;
const resources = new Set<unknown>(['Script', 'Stylesheet', 'Image', 'Font', 'Media', 'Manifest', 'TextTrack']);
const navigationEvents = new Set(['Page.frameStartedNavigating', 'Page.navigatedWithinDocument', 'Page.frameDetached']);

type NetworkSource = 'request' | 'resource';
type Failure = { source: 'page'; type: 'console-error' | 'exception' }
  | { source: NetworkSource; type: 'http'; status: number }
  | { source: NetworkSource; type: 'transport' };

function networkSource(type: unknown): NetworkSource | undefined {
  if (type === 'Fetch' || type === 'XHR') return 'request';
  if (resources.has(type)) return 'resource';
}

// Avoid ambiguous errors (e.g. ERR_FAILED), policy/CORS blocks and aborts.
const transportErrors = new Set([
  'net::ERR_CONNECTION_CLOSED', 'net::ERR_CONNECTION_RESET', 'net::ERR_CONNECTION_REFUSED',
  'net::ERR_CONNECTION_ABORTED', 'net::ERR_CONNECTION_TIMED_OUT', 'net::ERR_TIMED_OUT',
  'net::ERR_EMPTY_RESPONSE', 'net::ERR_ADDRESS_UNREACHABLE', 'net::ERR_NAME_NOT_RESOLVED',
]);

export async function readBrowserDiagnostics(contents: WebContents, origin: string, check: () => void, signal: AbortSignal): Promise<BrowserToolReply> {
  check();
  const current = browserUrl(contents.getURL());
  if (!current || current.origin !== origin || !isLocalBrowserUrl(current)) throw new Error('Browser diagnostics is only available on shared loopback pages.');

  const api = contents.debugger;
  const stop = new AbortController();
  const lost = new AbortController();
  const lifetime = AbortSignal.any([signal, lost.signal]);
  const observation = AbortSignal.any([lifetime, stop.signal]);
  const requests = new Map<string, { source: NetworkSource; wallTimeMs: number; monotonicStart: number }>();
  const failures = new Map<string, Failure & { count: number }>();
  let frame: { id: string; loaderId: string; url: string; urlFragment?: string; securityOrigin: string } | undefined;
  let context: number | undefined;
  let ownsDebugger = false;
  let limited = false;
  let startedAt = 0;
  let deadline = 0;
  let endsAt = 0;
  let requestStarts = 0;
  let count = 0;
  const sameOrigin = (value: unknown) => browserUrl(value)?.origin === origin;
  const inWindow = (timeMs: unknown) => typeof timeMs === 'number' && Number.isFinite(timeMs) && timeMs >= startedAt && timeMs < endsAt;
  function completionInWindow(request: { wallTimeMs: number; monotonicStart: number }, seconds: unknown) {
    // Network completion events have only a monotonic timestamp. The start
    // supplies both clocks; translate the elapsed time using that same request.
    return typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= request.monotonicStart
      && inWindow(request.wallTimeMs + (seconds - request.monotonicStart) * 1_000);
  }

  function limit() { limited = true; stop.abort(); }
  function record(failure: Failure) {
    const key = JSON.stringify(failure);
    const previous = failures.get(key);
    if (previous) previous.count++;
    else failures.set(key, { ...failure, count: 1 });
    if (++count >= failureLimit) limit();
  }
  function onDetach() {
    ownsDebugger = false;
    lost.abort();
  }
  function onMessage(_event: Electron.Event, method: string, data: any, sessionId: string) {
    if (sessionId || !frame || lifetime.aborted) return;
    const documentChanged = (method === 'Page.frameNavigated' && data.frame?.id === frame.id)
      || (navigationEvents.has(method) && data.frameId === frame.id)
      || (context !== undefined && (method === 'Runtime.executionContextsCleared'
        || (method === 'Runtime.executionContextDestroyed' && data.executionContextId === context)));
    if (documentChanged) { lost.abort(); return; }
    if (method === 'Runtime.executionContextCreated' && data.context?.auxData?.frameId === frame.id
      && data.context.auxData.isDefault === true && data.context.auxData.type === 'default') {
      if (context !== undefined && context !== data.context.id) lost.abort();
      else if (Number.isInteger(data.context.id)) context = data.context.id;
      return;
    }
    if (!startedAt || limited || performance.now() >= deadline) return;

    // Never serialize protocol objects, messages, stack frames or URLs. URLs
    // from the event are checked solely for provenance and aren't retained.
    if (method === 'Runtime.consoleAPICalled' && data.type === 'error' && context !== undefined
      && data.executionContextId === context && inWindow(data.timestamp) && sameOrigin(data.stackTrace?.callFrames?.[0]?.url)) {
      record({ source: 'page', type: 'console-error' });
    } else if (method === 'Runtime.exceptionThrown' && context !== undefined && inWindow(data.timestamp)) {
      const exception = data.exceptionDetails;
      if (exception?.executionContextId === context && sameOrigin(exception.stackTrace?.callFrames?.[0]?.url ?? exception.url)) {
        record({ source: 'page', type: 'exception' });
      }
    } else if (method === 'Network.requestWillBeSent') {
      // No redirect chains, requests from other frames/documents or requests
      // in flight when this observation began. Nothing is inferred from a lone completion.
      requests.delete(data.requestId);
      const source = networkSource(data.type);
      const wallTimeMs = typeof data.wallTime === 'number' ? data.wallTime * 1_000 : NaN;
      if (source && inWindow(wallTimeMs) && Number.isFinite(data.timestamp) && data.timestamp > 0
        && !data.redirectResponse && data.frameId === frame.id && data.loaderId === frame.loaderId
        && sameOrigin(data.documentURL) && sameOrigin(data.request?.url)) {
        if (++requestStarts > requestStartLimit || requests.size >= requestLimit) limit();
        else requests.set(data.requestId, { source, wallTimeMs, monotonicStart: data.timestamp });
      }
    } else if (method === 'Network.responseReceived') {
      const request = requests.get(data.requestId);
      if (!request) return;
      const status = data.response?.status;
      if (data.frameId !== frame.id || data.loaderId !== frame.loaderId || networkSource(data.type) !== request.source
        || !sameOrigin(data.response?.url) || data.response?.fromServiceWorker || !completionInWindow(request, data.timestamp)) {
        requests.delete(data.requestId);
      } else if (Number.isInteger(status) && status >= 400 && status <= 599) {
        requests.delete(data.requestId);
        record({ source: request.source, type: 'http', status });
      }
    } else if (method === 'Network.loadingFailed' || method === 'Network.loadingFinished') {
      const request = requests.get(data.requestId);
      requests.delete(data.requestId);
      if (request && method === 'Network.loadingFailed' && networkSource(data.type) === request.source
        && completionInWindow(request, data.timestamp) && !data.canceled && !data.blockedReason && !data.corsErrorStatus
        && transportErrors.has(data.errorText)) {
        record({ source: request.source, type: 'transport' });
      }
    }
  }

  // Only these read-only commands may be abandoned. The card remains busy
  // until finally detaches this protocol client; late settlements have no side effects.
  async function send(phase: { signal: AbortSignal; deadline: number }, method: string, params?: object) {
    const verify = () => {
      check();
      phase.signal.throwIfAborted();
      if (performance.now() >= phase.deadline) throw new Error();
    };
    verify();
    let abort!: () => void;
    const interrupted = new Promise<never>((_resolve, reject) => {
      abort = () => reject(phase.signal.reason);
      phase.signal.addEventListener('abort', abort, { once: true });
    });
    try {
      // Dispatch inside a promise so a synchronous throw also races any abort.
      const result = await Promise.race([interrupted, Promise.resolve().then(() => {
        verify();
        return api.sendCommand(method, params);
      })]);
      verify();
      return result;
    } finally { phase.signal.removeEventListener('abort', abort); }
  }
  function phase(ms: number) {
    return { signal: AbortSignal.any([lifetime, AbortSignal.timeout(ms)]), deadline: performance.now() + ms };
  }
  try {
    api.attach('1.3');
    ownsDebugger = true;
    api.on('message', onMessage);
    api.prependListener('detach', onDetach);
    const setup = phase(setupLimitMs);
    await send(setup, 'Page.enable');
    frame = (await send(setup, 'Page.getFrameTree')).frameTree?.frame;
    if (!frame?.id || !frame.loaderId || frame.securityOrigin !== origin || !sameOrigin(frame.url)) throw new Error();
    await send(setup, 'Runtime.enable');
    if (context === undefined) throw new Error();
    // Runtime.enable replays buffered console events; none count during setup.
    // Suppress inline POST data and minimize Chromium's own content buffers.
    // No header/body commands are used; extra-info events are ignored.
    await send(setup, 'Network.enable', { maxPostDataSize: 0, maxTotalBufferSize: 1, maxResourceBufferSize: 1 });
    const measuredStart = Date.now();
    // CDP can report fractional milliseconds. The integer host sample cannot
    // tell which events in its first millisecond came before observation.
    startedAt = measuredStart + 1;
    endsAt = measuredStart + browserDiagnosticsWindowMs;
    deadline = performance.now() + browserDiagnosticsWindowMs;
    await delay(browserDiagnosticsWindowMs, undefined, { signal: observation }).catch((error: unknown) => {
      if (!stop.signal.aborted) throw error;
    });
    startedAt = 0;
    const end = (await send(phase(verificationLimitMs), 'Page.getFrameTree')).frameTree?.frame;
    if (frame.id !== end?.id || frame.loaderId !== end.loaderId || frame.url !== end.url
      || frame.urlFragment !== end.urlFragment || origin !== end.securityOrigin) throw new Error();
    return { text: JSON.stringify({ limited, errors: [...failures.values()] }) };
  } catch {
    // In particular, a debugger failure must not leak a protocol error string.
    check();
    throw new Error('Browser diagnostics did not complete on the current shared page.');
  } finally {
    api.off('message', onMessage);
    api.off('detach', onDetach);
    // A detach event relinquishes ownership permanently, even if another
    // client has already attached by the time this continuation runs.
    try { if (ownsDebugger && api.isAttached()) api.detach(); }
    catch {
      check();
      throw new Error('Browser diagnostics could not release the target. Close this Browser card before retrying.');
    }
  }
}
