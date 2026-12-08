export type BrowserLocatorStep = ({ by: 'role'; role: string; name?: string; exact?: boolean }
  | { by: 'text' | 'label' | 'placeholder'; text: string; exact?: boolean }
  | { by: 'test-id' | 'css'; text: string }) & { nth?: number };
export type BrowserLocator = BrowserLocatorStep[];
export const locatorOperations = ['click', 'dblclick', 'hover', 'fill', 'press', 'check', 'uncheck', 'select', 'scroll-into-view', 'wait', 'count'] as const;
export const locatorStates = ['attached', 'detached', 'visible', 'hidden', 'enabled'] as const;
export type BrowserLocatorState = typeof locatorStates[number];

const record = (input: unknown): Record<string, unknown> => input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
const only = (input: object, keys: string[]) => Object.keys(input).every(key => keys.includes(key));
const boundedText = (value: unknown, limit: number): value is string => typeof value === 'string' && value.length <= limit && !!value.trim();

export function readBrowserLocator(input: unknown): BrowserLocator {
  if (!Array.isArray(input) || input.length < 1 || input.length > 5) throw new Error('Use 1–5 Playwright locator steps, from outer scope to target.');
  return input.map(step => {
    const fields = record(step);
    const { by, role, name, text, exact, nth } = fields;
    if (nth !== undefined && (typeof nth !== 'number' || !Number.isInteger(nth) || nth < 0 || nth > 999)) throw new Error('Locator nth must be an integer from 0 to 999.');
    const index = typeof nth === 'number' ? { nth } : {};
    const matching = typeof exact === 'boolean' ? { exact } : {};
    if (exact !== undefined && typeof exact !== 'boolean') throw new Error('Locator exact must be a boolean.');
    if (by === 'role' && typeof role === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(role) && (name === undefined || boundedText(name, 512))
      && only(fields, ['by', 'role', 'name', 'exact', 'nth'])) return { by, role, ...(typeof name === 'string' && { name }), ...matching, ...index };
    if ((by === 'label' || by === 'text' || by === 'placeholder') && boundedText(text, 512)
      && only(fields, ['by', 'text', 'exact', 'nth'])) return { by, text, ...matching, ...index };
    if ((by === 'test-id' || by === 'css') && boundedText(text, by === 'css' ? 1000 : 160) && (by !== 'css' || !text.includes('>>'))
      && only(fields, ['by', 'text', 'nth'])) return { by, text, ...index };
    throw new Error('Invalid Playwright locator step. Use role, text, label, placeholder, test-id, or CSS.');
  });
}
