// One tracker per live Browser channel. A conversation owns the tool calls,
// not the grants. Only an epoch transition drains work across all its cards.
const retiredTokenLimit = 4096;
type Token = string | undefined; // undefined is the pre-token extension
export type BrowserSessionWork = {
  session: AbortSignal;
  signal: AbortSignal;
  // A cancelled wait can report promptly, but its last probe and any CDP
  // cleanup must remain in the tracked work until they actually settle.
  rejectEarly(reason: unknown): void;
};
type Session = { token: Token; controller: AbortController; work: Set<Promise<unknown>> };

export function createBrowserSessions() {
  const retired = new Set<Token>();
  let wrapped = false;
  let current: Session | undefined;
  // Use a signal for this notification so a timed-out caller can unsubscribe
  // from a stuck renderer, rather than accumulating continuations on a promise.
  let draining: AbortController | undefined;
  let readingContext = false;

  function drain(former: Session, reason: Error) {
    former.controller.abort(reason);
    if (!former.work.size) return;
    const barrier = new AbortController();
    draining = barrier;
    // All dispatches from this session are synchronous to register before the
    // next request can retire it. No new work can start while draining.
    void Promise.allSettled(former.work).then(() => {
      if (draining === barrier) draining = undefined;
      barrier.abort();
    });
  }

  function retire(token: Token) {
    // Never evict a tombstone while the channel lives. At the cap we stop
    // admitting new epochs rather than treating an old token as fresh.
    if (retired.size < retiredTokenLimit) retired.add(token);
    if (!current || current.token !== token) return;
    const former = current;
    current = undefined;
    drain(former, new Error('The Pi browser session ended.'));
  }

  function suspend() {
    if (!current) return;
    const former = current;
    // Returning to the workspace may resume the same conversation, but its
    // new calls must wait even if their token is unchanged.
    current = { token: former.token, controller: new AbortController(), work: new Set() };
    drain(former, new Error('The Workspace Browser scope was suspended.'));
  }

  async function run<T>(token: Token, socket: AbortSignal, execute: (work: BrowserSessionWork) => Promise<T>): Promise<T> {
    socket.throwIfAborted();
    if (!current || current.token !== token) {
      if (retired.has(token) || (token === undefined && wrapped)) throw new Error('The Pi browser session ended.');
      if (retired.size >= retiredTokenLimit) throw new Error('The Browser session limit was reached. Open a new Pi terminal.');
      if (current) retire(current.token);
      current = { token, controller: new AbortController(), work: new Set() };
      if (token !== undefined) wrapped = true;
    }
    const epoch = current;
    const session = epoch.controller.signal;
    const signal = AbortSignal.any([socket, session]);
    if (draining) {
      const wake = AbortSignal.any([signal, draining.signal]);
      if (!wake.aborted) await new Promise<void>((resolve) => wake.addEventListener('abort', () => resolve(), { once: true }));
    }
    signal.throwIfAborted();
    let rejectEarly!: BrowserSessionWork['rejectEarly'];
    const early = new Promise<never>((_resolve, reject) => { rejectEarly = reject; });
    // Register work before entering the callback, including all renderer/CDP
    // calls it awaits and any cleanup in its finally blocks.
    const work = Promise.resolve().then(() => {
      signal.throwIfAborted();
      return execute({ session, signal, rejectEarly });
    });
    epoch.work.add(work);
    const forget = () => { epoch.work.delete(work); };
    void work.then(forget, forget);
    return Promise.race([work, early]);
  }

  return {
    end: retire,
    suspend,
    run,
    async readContext<T>(token: string, socket: AbortSignal, read: (valid: () => boolean) => Promise<T>) {
      const epoch = current;
      const retiredCount = retired.size;
      const valid = () => !socket.aborted && !draining && current === epoch && retired.size === retiredCount && !retired.has(token)
        && (epoch ? epoch.token === token : retiredCount < retiredTokenLimit);
      // A context probe never takes ownership, waits for a drain, or retires
      // a token. Bound concurrent lookups even if a provider read is stuck.
      if (readingContext || !valid()) return;
      readingContext = true;
      try { return await read(valid); }
      finally { readingContext = false; }
    },
    async finishTurn(token: Token, signal: AbortSignal, execute: (work: BrowserSessionWork) => Promise<void>) {
      if (current && current.token === token) await run(token, signal, execute);
    },
  };
}
