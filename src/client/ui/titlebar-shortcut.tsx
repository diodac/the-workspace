import type { ComponentProps } from 'react';

export function TitlebarShortcut({ count = 0, children, className, ...props }: ComponentProps<'button'> & { count?: number }) {
  const counted = count > 0;
  return <button type="button" {...props} className={className ? `titlebar-shortcut ${className}` : 'titlebar-shortcut'}
    data-counted={counted || undefined}>
    {children}
    {counted && <span className="titlebar-shortcut-count" aria-hidden="true">{count}</span>}
  </button>;
}
