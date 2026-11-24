import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';

export const restartEndpointFile = 'app-restart.json';
const maxReasonLength = 240;
export const maxRestartBodyBytes = maxReasonLength * 4;

export function validRestartReason(value: unknown): value is string {
  return typeof value === 'string' && value.length <= maxReasonLength && !/[\p{Cc}\p{Cf}]/u.test(value);
}

type Context = { hasUI: boolean; ui: { notify(message: string, type: 'info' | 'warning' | 'error'): void } };
type Pi = {
  registerTool(tool: {
    name: string; label: string; description: string; parameters: object;
    execute(id: string, input: { reason?: string }, signal: AbortSignal | undefined, update: unknown, ctx: Context): Promise<{ content: { type: 'text'; text: string }[]; details: object }>;
  }): void;
  on(name: 'agent_settled', handler: (event: { aborted: boolean }, ctx: Context) => Promise<void>): void;
};

export function installAppRestart(pi: Pi, endpoint: URL): void {
  if (!existsSync(endpoint)) return;
  let pending: string | undefined;
  pi.registerTool({
    name: 'app_restart', label: 'Restart The Workspace',
    description: 'When the user requests it, ask to restart The Workspace after your response. Finish the response without waiting for confirmation. Restart only loads the existing build; run the project build first if applying changes. This does not stop Pi or other terminals.',
    parameters: { type: 'object', properties: { reason: { type: 'string', maxLength: maxReasonLength } }, additionalProperties: false },
    async execute(_id, { reason = '' }, _signal, _update, ctx) {
      if (!ctx.hasUI) throw new Error('Restart requires an interactive Workspace session.');
      if (!validRestartReason(reason)) throw new Error('Invalid restart reason.');
      pending = reason.trim();
      return { content: [{ type: 'text', text: 'Restart confirmation will be requested after this response. The app will not restart without the user’s approval.' }], details: {} };
    },
  });
  pi.on('agent_settled', async ({ aborted }, ctx) => {
    const reason = pending;
    pending = undefined;
    if (aborted || reason === undefined) return;
    try {
      const { port, token } = JSON.parse(await readFile(endpoint, 'utf8'));
      if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) throw new Error();
      const response = await fetch(`http://127.0.0.1:${port}/restart`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: reason,
        redirect: 'error', signal: AbortSignal.timeout(2000),
      });
      if (response.status === 409) ctx.ui.notify('The Workspace is already asking for restart confirmation.', 'info');
      else if (response.status !== 202) throw new Error();
    } catch { ctx.ui.notify('Could not request a restart. Check that the built Workspace app is running.', 'error'); }
  });
}
