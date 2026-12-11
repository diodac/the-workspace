export type OpenTab = { kind: 'task'; id: string } | { kind: 'general'; id: string; title: string };
export const dashboardTabKey = 'dashboard';

export const screenTabPalette = [
  'red', 'orange', 'amber', 'yellow', 'lime', 'green', 'emerald', 'teal', 'cyan',
  'sky', 'blue', 'indigo', 'violet', 'purple', 'fuchsia', 'pink', 'rose',
  'slate', 'gray', 'zinc', 'neutral', 'stone', 'mauve', 'olive', 'mist', 'taupe',
] as const;
export type ScreenTabColor = typeof screenTabPalette[number];
export const isScreenTabColor = (value: unknown): value is ScreenTabColor =>
  screenTabPalette.some(color => color === value);
export type ScreenTabColors = Partial<Record<string, ScreenTabColor>>;
export type OpenTabsState = { openTabs: OpenTab[]; selectedTab: string | null; colors?: ScreenTabColors };

export const screenTabKey = ({ kind, id }: Pick<OpenTab, 'kind' | 'id'>) => `${kind}:${id}`;
export const maxScreenTitle = 80;
export const isScreenTitle = (value: unknown): value is string => typeof value === 'string'
  && value.length > 0 && value.length <= maxScreenTitle && value === value.trim() && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value);
