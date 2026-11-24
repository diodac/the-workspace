export type OpenTab = { kind: 'task'; id: string } | { kind: 'general'; id: string; title: string };
export type OpenTabsState = { openTabs: OpenTab[]; selectedTab: string | null };

export const screenTabKey = ({ kind, id }: Pick<OpenTab, 'kind' | 'id'>) => `${kind}:${id}`;
export const maxScreenTitle = 80;
export const isScreenTitle = (value: unknown): value is string => typeof value === 'string'
  && value.length > 0 && value.length <= maxScreenTitle && value === value.trim() && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value);
