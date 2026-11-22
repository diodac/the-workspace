import { isTagPreset, tagColor } from './tag-palette';
import { RE2JS } from 're2js';
import { z } from 'zod';
import { dynamicIconImports } from 'lucide-react/dynamic';

const color = z.string().min(1).max(100).regex(/^[#\w\s.,%()/-]+$/);
const priority = z.number().finite().optional();
const icon = z.string().refine((name) => Object.hasOwn(dynamicIconImports, name), 'Unknown Lucide icon').optional();
const rule = z.union([
  z.strictObject({ pattern: z.string().min(1).max(200), priority, icon }),
  z.strictObject({ pattern: z.string().min(1).max(200), preset: z.string().refine(isTagPreset, 'Unknown tag preset'), priority, icon }),
  z.strictObject({ pattern: z.string().min(1).max(200), background: color, text: color, border: color.optional(), priority, icon }),
]);
export type TagColorRule = z.infer<typeof rule>;
export function parseTagColorRules(value: unknown): TagColorRule[] {
  const parsed = z.array(rule).max(100).safeParse(value);
  if (!parsed.success) {
    const index = parsed.error.issues[0]?.path[0];
    throw new Error(typeof index === 'number' ? `Invalid tag style in rule ${index + 1}. Check its pattern, colors, and icon.` : 'Tag styles must be an array of at most 100 rules.');
  }
  const rules = parsed.data;
  for (const rule of rules) {
    try { RE2JS.compile(rule.pattern); } catch { throw new Error(`Invalid or unsupported regex: ${rule.pattern}`); }
    if ('background' in rule) for (const value of [rule.background, rule.text, rule.border]) if (value) tagColor(value);
  }
  return rules;
}
export function compileTagColorRules(rules: TagColorRule[]) {
  return rules.map((rule) => ({ rule, regex: RE2JS.compile(rule.pattern) }));
}
export function matchTagColor(tag: string, rules: ReturnType<typeof compileTagColorRules>) {
  return rules.find(({ regex }) => regex.matcher(tag).find())?.rule;
}

const presetIcons: Record<string, string> = { danger: 'triangle-alert' };
export function tagRuleIcon(rule: TagColorRule | undefined): string | undefined {
  if (!rule) return undefined;
  return rule.icon ?? ('preset' in rule && Object.hasOwn(presetIcons, rule.preset) ? presetIcons[rule.preset] : undefined);
}

export function sortTags(tags: readonly string[], rules: ReturnType<typeof compileTagColorRules>): string[] {
  return tags.map((tag, index) => ({ tag, index, priority: matchTagColor(tag, rules)?.priority ?? 0 }))
    .sort((a, b) => b.priority - a.priority || a.index - b.index)
    .map(({ tag }) => tag);
}

export function tagSettingsFromWorkspace(settings: { tagSettings?: unknown; tagColors?: unknown }): TagColorRule[] {
  return parseTagColorRules(Object.hasOwn(settings, 'tagSettings') ? settings.tagSettings : settings.tagColors ?? []);
}
