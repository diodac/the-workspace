export type PiResponseRef = { sessionId: string; entryId: string };
export type TerminalLink = `workspace://terminal/${string}/${string}`;
export type TerminalLinkRef = { coreId: string; address: string };

export const isHerdrAddress = (value: unknown): value is string => typeof value === 'string'
  && value.length <= 32 && /^t[a-z0-9]+$/.exec(value)?.[0] === value;

export const terminalLink = ({ coreId, address }: TerminalLinkRef): TerminalLink => `workspace://terminal/${coreId}/${address}`;

export function parseTerminalLink(href: unknown): TerminalLinkRef | undefined {
  if (typeof href !== 'string' || href.length > 86) return;
  const match = /^workspace:\/\/terminal\/([a-f0-9]{32})\/(t[a-z0-9]{1,31})$/.exec(href);
  if (match?.[0] === href) return { coreId: match[1], address: match[2] };
}

export const isTerminalLink = (href: unknown): href is TerminalLink => !!parseTerminalLink(href);

export function isPiLinkId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 && !/[^a-zA-Z0-9_.-]/.test(value);
}

export function isTaskId(id: string): boolean {
  return /^[a-z0-9]/.test(id) && !/[^a-z0-9._-]/.test(id) && !id.includes('..');
}

export function parseTaskLink(href: string | undefined): string | undefined {
  const prefix = 'workspace://task/';
  if (!href?.startsWith(prefix)) return;
  const id = href.slice(prefix.length);
  if (isTaskId(id)) return id;
}

export const piConversationLink = (id: string) => `workspace://pi/conversation/${id}`;

export function parsePiConversationLink(href: string) {
  const prefix = 'workspace://pi/conversation/';
  const id = href.startsWith(prefix) ? href.slice(prefix.length) : undefined;
  return isPiLinkId(id) ? id : undefined;
}

export function parsePiResponseLink(href: string): PiResponseRef | undefined {
  const match = /^workspace:\/\/pi\/response\/([a-zA-Z0-9_.-]{1,128})\/([a-zA-Z0-9_.-]{1,128})$/.exec(href);
  if (match?.[0] === href) return { sessionId: match[1], entryId: match[2] };
}
