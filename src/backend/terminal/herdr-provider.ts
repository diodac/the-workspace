import { activityFromReport, watchAgent, watchTerminalEvents } from './activity';
import { herdrDisplay, HerdrConnection } from './herdr';
import type { TerminalProvider } from './provider';
import { TerminalStream } from './stream';

const isAddress = (value: unknown): value is string => typeof value === 'string' && /^t\w+$/.test(value);
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const listChanges = new Set(['created', 'finished', 'removed', 'lost', 'restarted', 'labels']);

export const herdrProvider: TerminalProvider = {
  async connect() {
    const peer = await HerdrConnection.connect();
    return {
      coreId: peer.coreId,
      async list(labels = {}) {
        const { terminals } = await peer.call('terminal.list', { labels });
        if (!Array.isArray(terminals)) throw new Error('herdr-core did not return a terminal list.');
        return terminals.flatMap((item) => {
          const terminal = record(item);
          const { address, cwd, name, parent, state, labels } = terminal;
          if (state !== 'live' || !isAddress(address) || typeof cwd !== 'string') return [];
          return [{ address, cwd, name: typeof name === 'string' ? name : undefined,
            parent: isAddress(parent) ? parent : undefined, labels: record(labels), activity: activityFromReport(terminal) }];
        });
      },
      async launch({ colors, ...request }) {
        const { address } = await peer.call('terminal.run', { ...request, display: herdrDisplay(colors), no_parent: true, no_notify: true });
        if (!isAddress(address)) throw new Error('herdr-core did not return a terminal ID.');
        return address;
      },
      async setLabels(terminal, labels) { await peer.call('terminal.label', { terminal, labels }); },
      attach: (address, size, colors, observe) => TerminalStream.attach(peer, address, size, colors, observe),
      async end(terminal) { await peer.call('terminal.kill', { terminal }); },
      close: () => peer.close(),
    };
  },
  watchAgent,
  watchList(labels, changed) {
    return watchTerminalEvents({ labels }, {
      snapshot: changed,
      event: ({ type }) => { if (typeof type === 'string' && listChanges.has(type)) changed(); },
    });
  },
};
