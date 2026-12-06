import { createContext } from 'react';

export type FollowBrowserLink = (event: MouseEvent, element: Element, href: string, attachment?: string) => boolean;
export const BrowserLinkNavigation = createContext<FollowBrowserLink | undefined>(undefined);
