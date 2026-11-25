import { lstat, readFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { dirname } from 'node:path';

type Parameters = { level?: 'info' | 'warning' | 'critical'; title: string; message: string; key?: string };
type Pi = { registerTool(tool: {
  name: string; label: string; description: string; promptGuidelines: string[]; parameters: object;
  execute(id: string, args: Parameters, signal?: AbortSignal): Promise<{ content: { type: 'text'; text: string }[]; details: undefined }>;
}): void };

export default function install(pi: Pi) {
  const locator = process.env.WORKSPACE_NOTIFY_ENDPOINT;
  const token = process.env.WORKSPACE_NOTIFY_TOKEN;
  if (!locator || !token) return;
  pi.registerTool({
    name: 'workspace_notify', label: 'Notify in The Workspace',
    description: 'Report an update or problem to the user in The Workspace without waiting for a reply. The alert links to this Pi terminal. Info appears only in the alert list; warning surfaces a visible alert; critical may also play a sound.',
    promptGuidelines: ['Use workspace_notify for noteworthy updates during monitoring, not routine polls or every completed turn. Reserve critical for issues requiring prompt attention. Reuse a key for repeated observations of the same issue. Send a short summary without secrets or raw logs.'],
    parameters: { type: 'object', additionalProperties: false, required: ['title', 'message'], properties: {
      level: { type: 'string', enum: ['info', 'warning', 'critical'], description: 'Defaults to info.' },
      title: { type: 'string', minLength: 1, maxLength: 120 },
      message: { type: 'string', minLength: 1, maxLength: 500, description: 'What happened and why the user might need to act, in one line.' },
      key: { type: 'string', pattern: '^[a-zA-Z0-9_.:-]{1,80}$', description: 'Optional stable grouping key within this terminal.' },
    } },
    async execute(_id, args, signal) {
      const endpoint = await readFile(locator, 'utf8').then(text => JSON.parse(text) as unknown).catch(() => undefined);
      if (typeof endpoint !== 'string' || !/^\/tmp\/workspace-notify-[a-zA-Z0-9]{6}\/notify\.sock$/.test(endpoint)) throw new Error('The Workspace alert service is unavailable.');
      const folder = await lstat(dirname(endpoint)).catch(() => undefined);
      if (!folder?.isDirectory() || (folder.mode & 0o077) !== 0 || folder.uid !== process.getuid?.()) throw new Error('The Workspace alert service is unavailable.');
      await notify(endpoint, JSON.stringify({ token, alert: args }), signal);
      return { content: [{ type: 'text', text: 'Alert accepted by The Workspace.' }], details: undefined };
    },
  });
}

function notify(path: string, input: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const socket = createConnection(path);
    const fail = (message: string) => { socket.destroy(); reject(new Error(message)); };
    const abort = () => fail('Alert request cancelled.');
    signal?.addEventListener('abort', abort, { once: true });
    socket.once('close', () => signal?.removeEventListener('abort', abort));
    socket.setTimeout(5000, () => fail('The Workspace did not confirm the alert. Check before retrying.'));
    socket.on('error', () => fail('The Workspace alert service is unavailable.'));
    socket.once('connect', () => socket.write(`${input}\n`));
    let response = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      response += chunk;
      if (response.length > 4096) fail('Invalid alert response.');
    });
    socket.once('end', () => {
      try {
        const reply = JSON.parse(response);
        if (reply?.ok === true) resolve();
        else fail(typeof reply?.error === 'string' ? reply.error : 'The Workspace did not confirm the alert.');
      } catch { fail('The Workspace did not confirm the alert.'); }
    });
  });
}
