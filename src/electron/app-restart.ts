import { randomBytes } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { maxRestartBodyBytes, restartEndpointFile, validRestartReason } from '../backend/terminal/pi-app-restart';

export async function startAppRestartEndpoint(profile: string, confirm: (reason: string) => Promise<boolean>, restart: () => void): Promise<() => void> {
  const endpoint = join(profile, restartEndpointFile);
  const token = randomBytes(32).toString('hex');
  let pending = false;
  const server = createServer({ maxHeaderSize: 4096 }, async (request, reply) => {
    reply.setHeader('Connection', 'close');
    const end = (status: number) => { reply.statusCode = status; reply.end(); };
    if (request.method !== 'POST' || request.url !== '/restart') { end(404); return; }
    if (request.headers.authorization !== `Bearer ${token}`) { end(403); return; }
    let size = 0;
    let reason: string;
    try {
      const body: Buffer[] = [];
      for await (const chunk of request) {
        size += chunk.length;
        if (size > maxRestartBodyBytes) { end(413); return; }
        body.push(chunk);
      }
      reason = Buffer.concat(body).toString('utf8');
    } catch { return; }
    if (!validRestartReason(reason)) { end(400); return; }
    if (pending) { end(409); return; }
    pending = true;
    end(202);
    try { if (await confirm(reason.trim())) restart(); }
    catch (error) { console.error('Could not restart The Workspace:', error); }
    finally { pending = false; }
  });
  server.setTimeout(2500, (socket) => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  const address = server.address();
  const temporary = `${endpoint}.${token}.tmp`;
  try {
    if (!address || typeof address === 'string') throw new Error('Missing restart endpoint address.');
    await writeFile(temporary, JSON.stringify({ port: address.port, token, pid: process.pid }), { flag: 'wx', mode: 0o600 });
    await rename(temporary, endpoint);
  } catch (error) {
    server.close();
    await rm(temporary, { force: true });
    throw error;
  }
  return () => {
    server.close();
    server.closeAllConnections();
    try { if (JSON.parse(readFileSync(endpoint, 'utf8')).token === token) rmSync(endpoint); }
    catch { /* A missing or replaced endpoint does not prevent quitting. */ }
  };
}
