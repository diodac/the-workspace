import { createConnection, createServer, type Socket } from 'node:net';
import { lstat, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { readBrowserToolAction, type BrowserToolAction, type BrowserToolReply } from '../shared/browser';
import { isTerminalKey } from '../shared/desktop-api';

type BrowserChannelAction = BrowserToolAction | { action: 'pointer-done' } | { action: 'session-done' };
type Execute = (action: BrowserChannelAction, signal: AbortSignal, sessionToken?: string) => Promise<BrowserToolReply>;

export type BrowserPiEndpoint = { path: string; coreId: string; address: string };
export type BrowserChannelIdentity = BrowserPiEndpoint & { owner: object; root: string; taskId: string };
const browserChannelLimit = 128;

export function createBrowserChannels<Client, State>(createState: () => State,
  execute: (identity: BrowserChannelIdentity, clients: Client[], state: State, ...args: Parameters<Execute>) => Promise<BrowserToolReply>,
  watchEnd: (identity: BrowserChannelIdentity, ended: () => void) => () => void,
  onEnd: (attachment: string) => void) {
  type Listener = { controller: AbortController; close?: () => void };
  type Channel = { identity: BrowserChannelIdentity; clients: Map<string, Client>; state: State; listener?: Listener; unwatch?: () => void };
  const channels = new Map<string, Channel>();

  function lookup(identity: BrowserChannelIdentity) {
    const channel = channels.get(identity.path);
    const bound = channel?.identity;
    return bound?.owner === identity.owner && bound.root === identity.root && bound.taskId === identity.taskId
      && bound.coreId === identity.coreId && bound.address === identity.address ? channel : undefined;
  }

  function stopListener(channel: Channel) {
    const { listener } = channel;
    channel.listener = undefined;
    listener?.controller.abort();
    listener?.close?.();
  }

  function forget(channel: Channel) {
    if (channels.get(channel.identity.path) !== channel) return;
    channels.delete(channel.identity.path);
    stopListener(channel);
    channel.unwatch?.();
    for (const attachment of channel.clients.keys()) onEnd(attachment);
    channel.clients.clear();
  }

  function startListener(channel: Channel) {
    if (channel.listener) return;
    const listener: Listener = { controller: new AbortController() };
    channel.listener = listener;
    const { identity } = channel;
    void listenForBrowserActions(identity.path, (...args) => {
      if (channel.listener !== listener || !channel.clients.size) throw new Error('Attach this Pi terminal in The Workspace first.');
      return execute(identity, [...channel.clients.values()], channel.state, ...args);
    }, listener.controller.signal).then((close) => {
      if (channel.listener === listener) listener.close = close;
      else close();
    }, (error: unknown) => {
      if (channel.listener !== listener) return;
      channel.listener = undefined;
      console.error('Could not start the Pi Browser channel:', error);
    });
  }

  return {
    state(identity: BrowserChannelIdentity, attachment: string) {
      const channel = lookup(identity);
      if (channel?.clients.has(attachment)) return channel.state;
    },
    attach(identity: BrowserChannelIdentity, attachment: string, client: Client) {
      const existing = lookup(identity);
      if (existing) {
        existing.clients.set(attachment, client);
        startListener(existing);
        return;
      }
      // Never transfer state on an endpoint collision, or evict a still-live
      // Pi because its provider cannot currently confirm which terminals ended.
      if (channels.has(identity.path) || channels.size >= browserChannelLimit) return;
      const channel: Channel = { identity, clients: new Map([[attachment, client]]), state: createState() };
      channels.set(identity.path, channel);
      channel.unwatch = watchEnd(identity, () => forget(channel));
      if (channels.get(identity.path) === channel) startListener(channel);
      else channel.unwatch();
    },
    detach(attachment: string) {
      for (const channel of channels.values()) if (channel.clients.delete(attachment) && !channel.clients.size) stopListener(channel);
    },
    detachAll() {
      for (const channel of channels.values()) { channel.clients.clear(); stopListener(channel); }
    },
    forgetOwner(owner: object) {
      for (const channel of channels.values()) if (channel.identity.owner === owner) forget(channel);
    },
    closeAll() {
      for (const channel of channels.values()) forget(channel);
    },
  };
}

export async function listenForBrowserActions(piChannel: string, execute: Execute, startup?: AbortSignal) {
  const directory = dirname(piChannel);
  const folder = await lstat(directory);
  if (!folder.isDirectory() || (folder.mode & 0o077) !== 0 || folder.uid !== process.getuid?.()) {
    throw new Error('The Pi browser channel is not private. Open a new Pi terminal.');
  }
  const sockets = new Map<Socket, AbortController>();
  const server = createServer((socket) => {
    if (sockets.size >= 4) { socket.destroy(); return; }
    const operation = new AbortController();
    sockets.set(socket, operation);
    socket.once('close', () => { operation.abort(); sockets.delete(socket); });
    socket.on('error', () => socket.destroy());
    socket.setTimeout(15_000, () => socket.destroy());
    socket.setEncoding('utf8');
    let input = '';
    function receive(chunk: string) {
      input += chunk;
      if (input.length > 32 * 1024) { socket.destroy(); return; }
      const newline = input.indexOf('\n');
      if (newline < 0) return;
      socket.off('data', receive);
      void Promise.resolve().then(() => {
        operation.signal.throwIfAborted();
        const message = JSON.parse(input.slice(0, newline));
        // Keep accepting requests from the old extension. New requests carry a
        // private conversation token outside of the model's tool arguments.
        const wrapped = message && Object.hasOwn(message, 'sessionToken');
        const sessionToken = wrapped ? message.sessionToken : undefined;
        if (wrapped && !isTerminalKey(sessionToken)) throw new Error('Invalid Browser session token.');
        const inputValue = wrapped ? message.request : message;
        const action: BrowserChannelAction = inputValue?.action === 'pointer-done' ? { action: 'pointer-done' }
          : sessionToken && inputValue?.action === 'session-done' ? { action: 'session-done' }
          : readBrowserToolAction(inputValue);
        if (action.action === 'open') socket.setTimeout(120_000);
        if (action.action === 'wait') socket.setTimeout(action.timeoutMs + 5_000);
        return execute(action, operation.signal, sessionToken);
      }).then(
        (reply) => socket.end(JSON.stringify(reply)),
        (error: unknown) => socket.end(JSON.stringify({ error: error instanceof Error ? error.message : 'Browser action failed.' })),
      );
    }
    socket.on('data', receive);
  });
  const path = join(directory, 'browser.sock');
  function listen() {
    startup?.throwIfAborted();
    return new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, () => { server.off('error', reject); resolve(); });
    });
  }
  try {
    await listen();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    if (!await removeStaleSocket(path, startup)) {
      throw new Error('This Pi already has a browser channel. Close its other Workspace window or open a new Pi terminal.');
    }
    // Retry only once. Another window may have acquired the channel in the meantime.
    await listen();
  }
  return () => {
    server.close();
    for (const [socket, operation] of sockets) { operation.abort(); socket.destroy(); }
  };
}

async function removeStaleSocket(path: string, startup?: AbortSignal): Promise<boolean> {
  try {
    const before = await lstat(path);
    if (!before.isSocket() || before.uid !== process.getuid?.()) return false;
    const refused = await new Promise<boolean>((resolve) => {
      const probe = createConnection(path);
      const finish = (stale: boolean) => { probe.destroy(); resolve(stale); };
      probe.once('connect', () => finish(false));
      probe.once('error', (error: NodeJS.ErrnoException) => finish(error.code === 'ECONNREFUSED'));
      probe.setTimeout(500, () => finish(false));
    });
    if (!refused) return false;
    const after = await lstat(path);
    // Do not remove a replacement created while the probe was in flight.
    if (!after.isSocket() || before.dev !== after.dev || before.ino !== after.ino) return false;
    startup?.throwIfAborted();
    await unlink(path);
    return true;
  } catch {
    return false;
  }
}
