import { DynamicIcon, type IconName } from 'lucide-react/dynamic';
import { useEffect, useMemo, useState } from 'react';
import { compileTagColorRules, matchTagColor, sortTags, tagRuleIcon, type TagColorRule } from '../../shared/tag-colors';
import { tagColor, tagPreset } from '../../shared/tag-palette';
import { displayError } from './display-error';

const empty: TagColorRule[] = [];

export function useTagRules(root?: string) {
  const [snapshot, setSnapshot] = useState<{ root: string; rules: TagColorRule[]; error?: string }>();
  useEffect(() => {
    if (!root) return;
    let generation = 0;
    const load = () => {
      const current = ++generation;
      void window.workspace.getTagSettings(root).then((rules) => {
        if (current === generation) setSnapshot({ root, rules });
      }, (error: unknown) => {
        if (current === generation) setSnapshot({ root, rules: empty, error: displayError(error) });
      });
    };
    const unsubscribe = window.workspace.onTagSettingsChanged(load);
    load();
    return () => { generation++; unsubscribe(); };
  }, [root]);
  const current = snapshot?.root === root ? snapshot : undefined;
  const rules = current?.rules ?? empty;
  return { rules: useMemo(() => compileTagColorRules(rules), [rules]), error: current?.error };
}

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
