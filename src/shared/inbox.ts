import type { AlertSource } from './pi-alerts';

export type InboxProvider = 'pi' | 'slack' | 'github' | 'link' | 'manual';
export type InboxDisposition = { kind: 'active' } | { kind: 'snoozed'; until: number } | { kind: 'done' };
export type InboxRef = { id: string; version: string };
export type InboxItem = InboxRef & {
  provider: InboxProvider;
  title: string;
  context?: string;
  taskId?: string;
  addedAt: number;
  deadlineAt?: number;
  stale?: boolean;
  editable?: { url?: string };
  disposition: InboxDisposition;
};
export type InboxSnapshot = { root: string; revision: number; items: InboxItem[] };
export type InboxFields = { title: string; url?: string; deadlineAt?: number };
export type InboxDraft = InboxFields & { taskId?: string };
export type InboxEdit = InboxRef & InboxFields;
export type InboxChange = InboxRef & { disposition: InboxDisposition; expected: InboxDisposition };
export type InboxDestination = { kind: 'web'; url: string } | { kind: 'pi'; source: AlertSource };
