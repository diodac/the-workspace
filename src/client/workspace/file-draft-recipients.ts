import { useState } from 'react';
import type { TerminalContext } from '../../shared/desktop-api';
import type { PiHistoryRef } from '../../shared/pi-history';

type PiModule = { moduleId: string; label: string; context?: TerminalContext };
export type FileDraftRecipient = PiModule & { attach(path: string): Promise<'image' | 'reference'> };

export function useFileDraftRecipients(root: string, context: TerminalContext, focus: (moduleId: string) => void) {
  const [chats, setChats] = useState<ReadonlyMap<string, PiHistoryRef>>(() => new Map());
  function update(moduleId: string, ref?: PiHistoryRef) {
    setChats(current => {
      const previous = current.get(moduleId);
      if (previous?.attachment === ref?.attachment && previous?.sessionId === ref?.sessionId) return current;
      const next = new Map(current);
      if (ref) next.set(moduleId, ref);
      else next.delete(moduleId);
      return next;
    });
  }
  function choices(modules: readonly PiModule[]): FileDraftRecipient[] {
    if (typeof window.workspace.appendPiFileDraft !== 'function') return [];
    return modules.flatMap(module => {
      const ref = chats.get(module.moduleId);
      return ref ? [{ ...module, async attach(path) {
        const kind = await window.workspace.appendPiFileDraft(root, module.context ?? context, ref, path);
        focus(module.moduleId);
        return kind;
      } }] : [];
    });
  }
  return { update, choices };
}
