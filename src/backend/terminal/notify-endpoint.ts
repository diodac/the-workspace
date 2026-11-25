import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { readAlertInput, type AlertInput } from '../../shared/pi-alerts';
import { isTerminalKey } from '../../shared/desktop-api';

export const piNotifyLabel = 'workspace-app-notify-token';

export const notifyLocator = (profile: string) => join(profile, 'workspace-notify.json');

export async function startNotifyEndpoint(locator: string, report: (token: string, input: AlertInput) => Promise<void>) {
  const directory = await mkdtemp('/tmp/workspace-notify-');
  const path = join(directory, 'notify.sock');
  const temporary = `${locator}.${randomUUID()}.tmp`;
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    if (sockets.size >= 32) { socket.destroy(); return; }
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    socket.setTimeout(5000, () => socket.destroy());
    let input = '';
    socket.setEncoding('utf8');
    socket.on('data', function read(chunk: string) {
      input += chunk;
      if (Buffer.byteLength(input) > 4096) { socket.destroy(); return; }
      if (!input.includes('\n')) return;
      socket.off('data', read);
      void handle(input).then(() => socket.end('{"ok":true}'), (error: unknown) => {
        socket.end(JSON.stringify({ error: error instanceof Error ? error.message : 'Could not deliver the alert.' }));
      });
    });
  });
  async function handle(input: string) {
    const request = JSON.parse(input);
    if (!isTerminalKey(request?.token)) throw new Error('The alert source is not a Workspace Pi terminal.');
    await report(request.token, readAlertInput(request.alert));
  }
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, () => { server.off('error', reject); resolve(); });
    });
    server.on('error', error => console.error('Workspace alert endpoint failed:', error));
    await writeFile(temporary, JSON.stringify(path), { flag: 'wx', mode: 0o600 });
    await rename(temporary, locator);
  } catch (error) {
    server.close();
    await Promise.all([rm(directory, { recursive: true, force: true }), rm(temporary, { force: true })]);
    throw error;
  }
  server.unref();
  return { close() {
    server.close();
    for (const socket of sockets) socket.destroy();
    // Leave the locator for the next launch to replace atomically. The private socket is gone.
    rmSync(directory, { recursive: true, force: true });
  } };
}
