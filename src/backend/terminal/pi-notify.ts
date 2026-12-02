import { requestWorkspaceHost } from './pi-host-request';

type InboxParameters = { title: string; note?: string; url?: string; deadline?: string };
type AlertParameters = { level?: 'info' | 'warning' | 'critical'; title: string; message: string; key?: string };
type Pi = { registerTool<Parameters>(tool: {
  name: string; label: string; description: string; promptSnippet?: string; promptGuidelines: string[]; parameters: object;
  execute(id: string, args: Parameters, signal?: AbortSignal): Promise<{ content: { type: 'text'; text: string }[]; details: undefined }>;
}): void };

export default function install(pi: Pi) {
  if (!process.env.WORKSPACE_NOTIFY_ENDPOINT || !process.env.WORKSPACE_NOTIFY_TOKEN) return;
  pi.registerTool<{ terminal: string }>({
    name: 'workspace_terminal_link', label: 'Link to Herdr terminal',
    description: 'Get an internal Workspace Markdown link to a running local Herdr terminal started by this Pi session. Opens a read-only live preview only when the user clicks it.',
    promptSnippet: 'Offer a clickable Workspace preview of a live Herdr terminal you started.',
    promptGuidelines: ['Use workspace_terminal_link when the user wants to see or attach to a running Herdr command you started. Include the returned Markdown link in your answer instead of asking the user to type hc attach.'],
    parameters: { type: 'object', additionalProperties: false, required: ['terminal'], properties: {
      terminal: { type: 'string', pattern: '^t[a-z0-9]{1,31}$', description: 'Local Herdr terminal ID returned by hc run, such as t1xp.' },
    } },
    async execute(_id, { terminal }, signal) {
      const { terminalLink } = await requestWorkspaceHost({ terminalLink: terminal }, 'terminal link', signal);
      if (!terminalLink) throw new Error('The Workspace did not return a terminal link.');
      return { content: [{ type: 'text', text: `[Open terminal ${terminal}](${terminalLink})` }], details: undefined };
    },
  });
  pi.registerTool<AlertParameters>({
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
      await requestWorkspaceHost({ alert: args }, 'alert', signal);
      return { content: [{ type: 'text', text: 'Alert accepted by The Workspace.' }], details: undefined };
    },
  });
  pi.registerTool<InboxParameters>({
    name: 'workspace_inbox_add', label: 'Add to Workspace Inbox',
    description: 'Add a follow-up for the user to the Inbox sidebar. The app links it to this session’s task when applicable. Does not create a Workspace task or send a notification.',
    promptGuidelines: ['Use workspace_inbox_add when the user asks you to add a follow-up or has authorized collecting these items for them. Do not duplicate Pi questions, completed turns, or existing cases. Use a short actionable title; avoid secrets and raw logs. Do not invent a deadline.'],
    parameters: { type: 'object', additionalProperties: false, required: ['title'], properties: {
      title: { type: 'string', minLength: 1, maxLength: 160 },
      note: { type: 'string', maxLength: 1000, description: 'Optional plain-text context shown under the title.' },
      url: { type: 'string', maxLength: 2048, description: 'Optional HTTP(S) link to the source.' },
      deadline: { type: 'string', description: 'Optional ISO 8601 deadline with a time and explicit UTC offset, e.g. 2026-12-01T10:00:00+01:00. Omit if unknown.' },
    } },
    async execute(_id, args, signal) {
      await requestWorkspaceHost({ inbox: args }, 'Inbox', signal);
      return { content: [{ type: 'text', text: 'Added to the Workspace Inbox.' }], details: undefined };
    },
  });
}
