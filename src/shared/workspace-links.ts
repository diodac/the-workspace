export type PiResponseRef = { sessionId: string; entryId: string };
export type TerminalLink = `workspace://terminal/${string}/${string}`;
export type TerminalLinkRef = { coreId: string; address: string };
export type LivePiLink = `workspace://pi/live/${string}/${string}`;
const livePiPrefix = 'workspace://pi/live/';

export const isHerdrAddress = (value: unknown): value is string => typeof value === 'string'
  && value.length <= 32 && /^t[a-z0-9]+$/.exec(value)?.[0] === value;

export const terminalLink = ({ coreId, address }: TerminalLinkRef): TerminalLink => `workspace://terminal/${coreId}/${address}`;
export const livePiLink = ({ coreId, address }: TerminalLinkRef): LivePiLink => `${livePiPrefix}${coreId}/${address}`;

function parseTerminalRef(path: string): TerminalLinkRef | undefined {
  const match = /^([a-f0-9]{32})\/(t[a-z0-9]{1,31})$/.exec(path);
  if (match?.[0] === path) return { coreId: match[1], address: match[2] };
}

export function parseTerminalLink(href: unknown): TerminalLinkRef | undefined {
  const prefix = 'workspace://terminal/';
  if (typeof href === 'string' && href.startsWith(prefix)) return parseTerminalRef(href.slice(prefix.length));
}

export const terminalObserverTitle = (href: TerminalLink) => `Terminal ${parseTerminalLink(href)?.address ?? ''}`;
export const isTerminalLink = (href: unknown): href is TerminalLink => !!parseTerminalLink(href);

export function parseLivePiLink(href: unknown): TerminalLinkRef | undefined {
  if (typeof href === 'string' && href.startsWith(livePiPrefix)) return parseTerminalRef(href.slice(livePiPrefix.length));
}

export function parsePiSessionReference(input: unknown): TerminalLinkRef {
  if (typeof input === 'string' && input.length <= 128) {
    const link = parseLivePiLink(input);
    if (link) return link;
    // Legacy copies were plain text. Keep accepting their leading/trailing whitespace,
    // but run their terminal and core parts through the same parser as the deep link.
    const legacy = /^Pi session: Herdr terminal (\S+) \(core ID: ([^)]+)\)$/.exec(input.trim());
    const ref = legacy && parseTerminalRef(`${legacy[2]}/${legacy[1]}`);
    if (ref) return ref;
  }
  throw new Error('Provide the workspace://pi/live/… link from Copy Pi session reference, or the legacy full reference.');
}

export type PiNavigationLink = { kind: 'live-pi'; ref: TerminalLinkRef } | { kind: 'pi-conversation'; sessionId: string };
export type WorkspaceNavigationLink = { kind: 'task'; id: string } | PiNavigationLink;
export type WorkspaceLinkResult = { href: string; label: string };
export type PiConversationResult = { link: WorkspaceLinkResult; reference: string };

export function parsePiNavigationLink(href: string): PiNavigationLink | undefined {
  const ref = parseLivePiLink(href);
  if (ref) return { kind: 'live-pi', ref };
  const sessionId = parsePiConversationLink(href);
  if (sessionId) return { kind: 'pi-conversation', sessionId };
}

export function parseWorkspaceNavigationLink(href: string | undefined): WorkspaceNavigationLink | undefined {
  if (!href) return;
  const id = parseTaskLink(href);
  return id ? { kind: 'task', id } : parsePiNavigationLink(href);
}

export function isPiLinkId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 && !/[^a-zA-Z0-9_.-]/.test(value);
}

export function isTaskId(id: string): boolean {
  return /^[a-z0-9]/.test(id) && !/[^a-z0-9._-]/.test(id) && !id.includes('..');
}

export const taskLink = (id: string) => `workspace://task/${id}`;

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
