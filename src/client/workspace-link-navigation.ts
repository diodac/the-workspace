import { createContext } from 'react';

export const WorkspaceLinkNavigation = createContext<((href: string, signal?: AbortSignal) => Promise<void>) | null>(null);
