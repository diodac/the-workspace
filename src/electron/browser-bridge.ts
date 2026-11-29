import { createConnection, createServer, type Socket } from 'node:net';
import { lstat, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { readBrowserToolAction, type BrowserToolAction, type BrowserToolReply } from '../shared/browser';

type BrowserChannelAction = BrowserToolAction | { action: 'pointer-done' };

export function createBrowserChannels<Client>(execute: (path: string, clients: Client[], action: BrowserChannelAction, signal: AbortSignal) => Promise<BrowserToolReply>) {
  type Channel = { clients: Map<string, Client>; close?: () => void };
  const channels = new Map<string, Channel>();

  function prune(path: string, channel: Channel) {
    // Keep a pending listener registered until startup completes, even if the view reconnects meanwhile.
    if (channel.clients.size || !channel.close) return;
    channels.delete(path);
    channel.close();
  }

  return {
    attach(path: string, attachment: string, client: Client) {
      const existing = channels.get(path);
      if (existing) { existing.clients.set(attachment, client); return; }
      const channel: Channel = { clients: new Map([[attachment, client]]) };
      channels.set(path, channel);
      void listenForBrowserActions(path, (action, signal) => execute(path, [...channel.clients.values()], action, signal)).then((close) => {
        channel.close = close;
        prune(path, channel);
      }, (error: unknown) => {
        channels.delete(path);
        if (channel.clients.size) console.error('Could not start the Pi Browser channel:', error);
      });
    },
    detach(attachment: string) {
      for (const [path, channel] of channels) if (channel.clients.delete(attachment)) prune(path, channel);
    },
    closeAll() {
      for (const [path, channel] of channels) { channel.clients.clear(); prune(path, channel); }
    },
  };
}

export async function listenForBrowserActions(piChannel: string, execute: (action: BrowserChannelAction, signal: AbortSignal) => Promise<BrowserToolReply>) {
  const directory = dirname(piChannel);
  const folder = await lstat(directory);
  if (!folder.isDirectory() || (folder.mode & 0o077) !== 0 || folder.uid !== process.getuid?.()) {
    throw new Error('The Pi browser channel is not private. Open a new Pi terminal.');
  }
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    if (sockets.size >= 4) { socket.destroy(); return; }
    sockets.add(socket);
    const operation = new AbortController();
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
        const inputValue = JSON.parse(input.slice(0, newline));
        // Lifecycle messages are private to the extension, not part of the model's tool schema.
        const action: BrowserChannelAction = inputValue?.action === 'pointer-done' ? { action: 'pointer-done' } : readBrowserToolAction(inputValue);
        if (action.action === 'open') socket.setTimeout(120_000);
        if (action.action === 'wait') socket.setTimeout(action.timeoutMs + 5_000);
        return execute(action, operation.signal);
      }).then(
        (reply) => socket.end(JSON.stringify(reply)),
        (error: unknown) => socket.end(JSON.stringify({ error: error instanceof Error ? error.message : 'Browser action failed.' })),
      );
    }
    socket.on('data', receive);
  });
  const path = join(directory, 'browser.sock');
  function listen() {
    return new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, () => { server.off('error', reject); resolve(); });
    });
  }
  try {
    await listen();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    if (!await removeStaleSocket(path)) {
      throw new Error('This Pi already has a browser channel. Close its other Workspace window or open a new Pi terminal.');
    }
    // Retry only once. Another window may have acquired the channel in the meantime.
    await listen();
  }
  return () => {
    server.close();
    for (const socket of sockets) socket.destroy();
  };
}

async function removeStaleSocket(path: string): Promise<boolean> {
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
    await unlink(path);
    return true;
  } catch {
    return false;
  }
}
