import { DynamicIcon, type IconName } from 'lucide-react/dynamic';
import { type compileTagColorRules, matchTagColor, sortTags, tagRuleIcon } from '../../shared/tag-colors';
import { tagColor, tagPreset } from '../../shared/tag-palette';

export function TaskTags({ tags, rules }: { tags: string[]; rules: ReturnType<typeof compileTagColorRules> }) {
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
    return <span key={tag} title={tag} data-task-tag={tag} className="task-tag inline-flex items-center gap-1 border border-transparent" style={style}>
      {icon && <DynamicIcon name={icon} aria-hidden="true" className="size-3 shrink-0" />}{tag}
    </span>;
  });
}
