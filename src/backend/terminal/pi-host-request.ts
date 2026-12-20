import { lstat, readFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { dirname } from 'node:path';

// Shared by installed Pi extensions. The locator can change when Electron restarts.
export async function requestWorkspaceHost(fields: object, subject: string, signal?: AbortSignal, timeout = 5000) {
  signal?.throwIfAborted();
  const locator = process.env.WORKSPACE_NOTIFY_ENDPOINT;
  const token = process.env.WORKSPACE_NOTIFY_TOKEN;
  const unavailable = `The Workspace ${subject} service is unavailable.`;
  if (!locator || !token) throw new Error(unavailable);
  const endpoint = await readFile(locator, 'utf8').then(text => JSON.parse(text) as unknown).catch(() => undefined);
  if (typeof endpoint !== 'string' || !/^\/tmp\/workspace-notify-[a-zA-Z0-9]{6}\/notify\.sock$/.test(endpoint)) throw new Error(unavailable);
  const folder = await lstat(dirname(endpoint)).catch(() => undefined);
  if (!folder?.isDirectory() || (folder.mode & 0o077) !== 0 || folder.uid !== process.getuid?.()) throw new Error(unavailable);
  signal?.throwIfAborted();

  const isCanvas = Object.hasOwn(fields, 'canvas');
  const request = `${JSON.stringify({ ...fields, token })}\n`;
  if (isCanvas && Buffer.byteLength(request) > 768 * 1024) throw new Error('The Canvas request is limited to 768 KiB.');
  const maxReply = Object.hasOwn(fields, 'canvasScreenshot') ? 2 * 1024 * 1024
    : Object.hasOwn(fields, 'agents') ? 128 * 1024 : isCanvas ? 64 * 1024 : 4096;
  return new Promise<{ attended: boolean; link?: { href: string; label: string }; reference?: string; image?: string; agents?: unknown; canvas?: unknown }>((resolve, reject) => {
    const socket = createConnection(endpoint);
    const fail = (message: string) => { socket.destroy(); reject(new Error(message)); };
    const notConfirmed = `The Workspace did not confirm the ${subject} request.`;
    const abort = () => fail(`${subject} request cancelled.`);
    signal?.addEventListener('abort', abort, { once: true });
    socket.once('close', () => signal?.removeEventListener('abort', abort));
    socket.setTimeout(timeout, () => fail(`${notConfirmed} Check before retrying.`));
    socket.on('error', () => fail(unavailable));
    socket.once('connect', () => socket.write(request));
    let response = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      response += chunk;
      if (response.length > maxReply) fail(`Invalid ${subject} response.`);
    });
    socket.once('end', () => {
      try {
        const reply = JSON.parse(response);
        if (reply?.ok === true) {
          const { href, label } = reply.link ?? {};
          resolve({ attended: reply.attended === true, link: typeof href === 'string' && typeof label === 'string' ? { href, label } : undefined,
            reference: Object.hasOwn(fields, 'resumePi') && typeof reply.reference === 'string' ? reply.reference : undefined,
            image: typeof reply.image === 'string' && Object.hasOwn(fields, 'canvasScreenshot') ? reply.image : undefined,
            agents: Object.hasOwn(fields, 'agents') ? reply.agents : undefined,
            canvas: isCanvas ? reply.canvas : undefined });
        }
        else fail(typeof reply?.error === 'string' ? reply.error : notConfirmed);
      } catch { fail(notConfirmed); }
    });
  });
}
