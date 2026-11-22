import colors from 'tailwindcss/colors';

const families = Object.fromEntries(Object.entries(colors).filter(([, value]) => typeof value === 'object')) as Record<string, Record<string, string>>;
const aliases: Record<string, string> = { success: 'green', warning: 'amber', error: 'red', danger: 'red', info: 'blue' };

// These names correspond to the app's semantic color variables in style.css.
const themeColors = new Set([
  'background', 'foreground', 'card', 'card-foreground', 'popover', 'popover-foreground',
  'primary', 'primary-foreground', 'secondary', 'secondary-foreground', 'muted', 'muted-foreground',
  'accent', 'accent-foreground', 'destructive', 'border', 'input', 'ring', 'sidebar', 'sidebar-selected',
  'success', 'success-foreground', 'success-border', 'warning', 'warning-foreground', 'warning-border',
  'warning-indicator', 'error', 'error-foreground', 'error-border', 'info', 'info-foreground', 'info-border',
  'attachment', 'attachment-foreground', 'message-user', 'message-user-foreground', 'message-user-border',
  'message-user-attachment', 'message-user-attachment-text', 'message-user-attachment-background',
  'message-user-attachment-border', 'message-user-attachment-hover',
]);

export function isTagPreset(value: string): boolean {
  return Object.hasOwn(aliases, value) || Object.hasOwn(families, value);
}

/** Resolve app theme tokens and palette shades; leave ordinary CSS colors intact. */
export function tagColor(value: string): string {
  if (themeColors.has(value)) return `var(--${value})`;
  const match = /^([a-z]+)-(\d+)$/.exec(value);
  if (!match) return value;
  const shade = families[match[1]]?.[match[2]];
  if (!shade) throw new Error(`Unknown Tailwind color: ${value}`);
  return shade;
}

export function tagPreset(value: string) {
  const family = families[aliases[value] ?? value];
  if (!family) throw new Error(`Unknown tag preset: ${value}`);
  return { lightBackground: family['100'], lightText: family['900'], lightBorder: family['300'],
    darkBackground: family['950'], darkText: family['200'], darkBorder: family['700'] };
}
