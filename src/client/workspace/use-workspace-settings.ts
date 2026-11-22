import { useEffect, useMemo, useState } from 'react';
import { compileTagColorRules } from '../../shared/tag-colors';
import { defaultMarkdownTextWidthCh, defaultPiScrollSensitivity, type WorkspaceSettings } from '../../shared/workspace-settings';
import { displayError } from './display-error';

const defaults: WorkspaceSettings = { tagRules: [], piScrollSensitivity: defaultPiScrollSensitivity, markdownTextWidthCh: defaultMarkdownTextWidthCh };

export function useWorkspaceSettings(root?: string) {
  const [snapshot, setSnapshot] = useState<{ root: string; settings: WorkspaceSettings; fileError?: string }>();
  useEffect(() => {
    if (!root) return;
    let generation = 0;
    const load = () => {
      const current = ++generation;
      void window.workspace.getWorkspaceSettings(root).then((settings) => {
        if (current !== generation) return;
        setSnapshot((previous) => {
          const last = previous?.root === root ? previous.settings : defaults;
          return { root, settings: { ...settings,
            piScrollSensitivity: settings.piScrollSensitivity ?? last.piScrollSensitivity,
            markdownTextWidthCh: settings.markdownTextWidthCh ?? last.markdownTextWidthCh,
          } };
        });
      }, (error: unknown) => {
        if (current !== generation) return;
        setSnapshot((previous) => ({ root, settings: previous?.root === root ? previous.settings : defaults, fileError: displayError(error) }));
      });
    };
    const unsubscribe = window.workspace.onWorkspaceSettingsChanged(load);
    load();
    return () => { generation++; unsubscribe(); };
  }, [root]);
  const current = snapshot?.root === root ? snapshot : undefined;
  const { tagRules, ...settings } = current?.settings ?? defaults;
  return { ...settings, fileError: current?.fileError, tagRules: useMemo(() => compileTagColorRules(tagRules), [tagRules]),
    piScrollSensitivity: settings.piScrollSensitivity ?? defaultPiScrollSensitivity,
    markdownTextWidthCh: settings.markdownTextWidthCh ?? defaultMarkdownTextWidthCh };
}
