import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { readAlertInput, type AlertInput } from '../../shared/pi-alerts';
import { isTerminalKey } from '../../shared/desktop-api';
import type { PiConversationResult, WorkspaceLinkResult } from '../../shared/workspace-links';

export const notifyLocator = (profile: string) => join(profile, 'workspace-notify.json');

export async function startNotifyEndpoint(locator: string, handlers: {
  reportAlert(token: string, input: AlertInput): Promise<void>;
  addInboxCase(token: string, input: unknown): Promise<void>;
  buildWorkspaceLink(token: string, input: unknown): Promise<WorkspaceLinkResult>;
  startTaskPi(token: string, input: unknown, signal: AbortSignal): Promise<WorkspaceLinkResult>;
  resumePi(token: string, sessionId: unknown, signal: AbortSignal): Promise<PiConversationResult>;
  capturePiCanvas(token: string, file: unknown, signal: AbortSignal): Promise<string>;
  handlePiCanvas(token: string, input: unknown, signal: AbortSignal): Promise<unknown>;
  queryAgents(token: string, input: unknown): Promise<unknown>;
  isPiAttended(token: string): boolean;
}) {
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
      if (Buffer.byteLength(input) > 768 * 1024) { socket.destroy(); return; }
      if (!input.includes('\n')) return;
      socket.off('data', read);
      void handle(input, socket).then(result => socket.end(JSON.stringify({ ok: true, ...result })),  (error: unknown) => {
        socket.end(JSON.stringify({ error: error instanceof Error ? error.message : 'Could not complete the Workspace request.' }));
      });
    });
  });
  async function handle(input: string, socket: Socket) {
    const request = JSON.parse(input);
    if (!isTerminalKey(request?.token)) throw new Error('The source is not a Workspace Pi terminal.');
    if (Object.hasOwn(request, 'canvas')) {
      if (Object.keys(request).length !== 2) throw new Error('Invalid Canvas request envelope.');
      socket.setTimeout(30_000);
      const cancellation = new AbortController();
      socket.once('close', () => cancellation.abort());
      return { canvas: await handlers.handlePiCanvas(request.token, request.canvas, cancellation.signal) };
    }
    if (Buffer.byteLength(input) > 32 * 1024) throw new Error('The Workspace request is too large.');
    if (Object.hasOwn(request, 'agents')) return { agents: await handlers.queryAgents(request.token, request.agents) };
    if (request.attention === true) return { attended: handlers.isPiAttended(request.token) };
    if (Object.hasOwn(request, 'startTaskPi') || Object.hasOwn(request, 'resumePi') || Object.hasOwn(request, 'canvasScreenshot')) {
      socket.setTimeout(30_000);
      const cancellation = new AbortController();
      socket.once('close', () => cancellation.abort());
      if (Object.hasOwn(request, 'canvasScreenshot')) {
        return { image: await handlers.capturePiCanvas(request.token, request.canvasScreenshot, cancellation.signal) };
      }
      if (Object.hasOwn(request, 'resumePi')) return handlers.resumePi(request.token, request.resumePi, cancellation.signal);
      return { link: await handlers.startTaskPi(request.token, request.startTaskPi, cancellation.signal) };
    }
    if (Object.hasOwn(request, 'workspaceLink')) return { link: await handlers.buildWorkspaceLink(request.token, request.workspaceLink) };
    // Already-running Pi sessions keep their old tools until /reload.
    if (Object.hasOwn(request, 'terminalLink')) {
      const { href } = await handlers.buildWorkspaceLink(request.token, { kind: 'terminal', target: request.terminalLink });
      return { terminalLink: href };
    }
    if (Object.hasOwn(request, 'inbox')) await handlers.addInboxCase(request.token, request.inbox);
    else await handlers.reportAlert(request.token, readAlertInput(request.alert));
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
