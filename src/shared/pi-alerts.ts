import type { AgentSession, TerminalContext } from './desktop-api';

export const alertLevels = ['info', 'warning', 'critical'] as const;
export type AlertLevel = typeof alertLevels[number];
export type AlertInput = { level: AlertLevel; title: string; message: string; key?: string };
export type AlertSource = { context: TerminalContext; session: AgentSession; coreId: string; address: string };
export type PiAlert = Omit<AlertInput, 'key'> & {
  id: string;
  source: AlertSource;
  updatedAt: number;
  count: number;
  unread: boolean;
};
export type PiAlertsSnapshot = { root: string; revision: number; alerts: PiAlert[]; open?: { id: string; sequence: number } };
export type PiAlertsUpdate = PiAlertsSnapshot & { presentation?: { id: string } };
export type PiAlertNavigation = { alert: PiAlert; live: boolean };

export function readAlertInput(value: unknown): AlertInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid alert.');
  const { level = 'info', title, message, key, ...extra } = value as Record<string, unknown>;
  const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max
    && !!value.trim() && !/[\x00-\x1f\x7f-\x9f]/.test(value);
  if (Object.keys(extra).length || !alertLevels.some(item => item === level) || !text(title, 120) || !text(message, 500)
    || (key !== undefined && (typeof key !== 'string' || !/^[a-zA-Z0-9_.:-]{1,80}$/.test(key)))) throw new Error('Invalid alert level, title, message or grouping key.');
  return { level: level as AlertLevel, title: title.trim(), message: message.trim(), key };
}

export function alertPresentation(level: AlertLevel, foreground: boolean): 'list' | 'banner' | 'banner-sound' | 'system' | 'system-sound' {
  if (level === 'info') return 'list';
  if (level === 'warning') return foreground ? 'banner' : 'system';
  return foreground ? 'banner-sound' : 'system-sound';
}
