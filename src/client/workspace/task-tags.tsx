import { DynamicIcon, type IconName } from 'lucide-react/dynamic';
import { type compileTagColorRules, matchTagColor, sortTags, tagRuleIcon } from '../../shared/tag-colors';
import { tagColor, tagPreset } from '../../shared/tag-palette';
import { Badge } from '../ui/shadcn/badge';

export function TaskTags({ tags, rules, compact = false }: { tags: string[]; compact?: boolean; rules: ReturnType<typeof compileTagColorRules> }) {
  return sortTags(tags, rules).map((tag) => {
    const rule = matchTagColor(tag, rules);
    const icon = tagRuleIcon(rule) as IconName | undefined;
    const style = rule && 'preset' in rule ? (() => {
      const palette = tagPreset(rule.preset);
      return { backgroundColor: `light-dark(${palette.lightBackground}, ${palette.darkBackground})`,
        color: `light-dark(${palette.lightText}, ${palette.darkText})`, borderColor: `light-dark(${palette.lightBorder}, ${palette.darkBorder})` };
    })() : rule && 'background' in rule ? {
      backgroundColor: tagColor(rule.background), color: tagColor(rule.text), borderColor: tagColor(rule.border ?? rule.background),
    } : undefined;
    return <Badge key={tag} variant="secondary" title={tag} data-task-tag={tag} style={style}
      className="h-auto max-w-full justify-start overflow-visible rounded-full bg-muted leading-5 font-normal whitespace-normal text-muted-foreground transition-none [overflow-wrap:anywhere] in-[.task-card]:font-mono in-[.task-card]:text-[11px] in-[.task-card]:leading-4">
      {icon && <DynamicIcon name={icon} aria-hidden="true" className="size-3 shrink-0" />}{compact ? tag.replace(/^status:/i, '') : tag}
    </Badge>;
  });
}
