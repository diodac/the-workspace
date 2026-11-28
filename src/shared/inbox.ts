import type { AlertSource } from './pi-alerts';

export const inboxNoteMaxLength = 1000;
export const defaultInboxNowLimit = 1;
export const maxInboxNowLimit = 20;

export type InboxProvider = 'pi' | 'slack' | 'github' | 'link' | 'manual';
export type InboxDisposition = { kind: 'active' } | { kind: 'snoozed'; until: number } | { kind: 'done' };
export type InboxRef = { id: string; version: string };
export type InboxItem = InboxRef & {
  provider: InboxProvider;
  title: string;
  note?: string;
  context?: string;
  taskId?: string;
  addedAt: number;
  deadlineAt?: number;
  stale?: boolean;
  conversationHref?: string;
  inNow?: boolean;
  deleting?: true;
  editable?: { url?: string };
  disposition: InboxDisposition;
};
export type InboxSnapshot = { root: string; revision: number; items: InboxItem[]; nowLimit: number };
export type InboxFields = { title: string; note?: string; url?: string; deadlineAt?: number };
export type InboxDraft = InboxFields & { taskId?: string };
export type InboxEdit = InboxRef & InboxFields;
export type InboxNowChange = InboxRef & { pinned: boolean };
export type InboxChange = InboxRef & { disposition: InboxDisposition; expected: InboxDisposition };
export type InboxDestination = { kind: 'web'; url: string } | { kind: 'pi'; source: AlertSource };
