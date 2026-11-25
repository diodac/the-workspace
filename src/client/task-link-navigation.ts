import { createContext } from 'react';

export const TaskLinkNavigation = createContext<((id: string, signal?: AbortSignal) => Promise<void>) | null>(null);
