import { createContext, useCallback, useContext, useId, useLayoutEffect, useState } from 'react';
import type { FocusEventHandler, PointerEventHandler, ReactNode } from 'react';

type Input = 'pointer' | 'focus';
type Hint = { owner: string; moduleId: string };
type SetHint = (input: Input, owner: string, moduleId?: string) => void;
export const ModuleReferenceContext = createContext<SetHint | null>(null);

export function useModuleReferences() {
  const [hints, setHints] = useState<Partial<Record<Input, Hint>>>({});
  const setHint = useCallback<SetHint>((input, owner, moduleId) => {
    setHints((current) => {
      const hint = current[input];
      if (moduleId) {
        if (hint?.owner === owner && hint.moduleId === moduleId) return current;
        return { ...current, [input]: { owner, moduleId } };
      }
      return hint?.owner === owner ? { ...current, [input]: undefined } : current;
    });
  }, []);
  return { setHint, moduleId: (hints.pointer ?? hints.focus)?.moduleId };
}

export function useModuleReference(moduleId?: string) {
  const setHint = useContext(ModuleReferenceContext);
  const owner = useId();
  useLayoutEffect(() => () => {
    setHint?.('pointer', owner);
    setHint?.('focus', owner);
  }, [setHint, owner, moduleId]);
  return {
    onPointerEnter: ((event) => {
      if (event.pointerType !== 'touch') setHint?.('pointer', owner, moduleId);
    }) satisfies PointerEventHandler<HTMLElement>,
    onPointerLeave: () => setHint?.('pointer', owner),
    onFocus: ((event) => {
      if (event.currentTarget.matches(':focus-visible')) setHint?.('focus', owner, moduleId);
    }) satisfies FocusEventHandler<HTMLElement>,
    onBlur: () => setHint?.('focus', owner),
  };
}

export function ModuleReference({ moduleId, children }: { moduleId?: string; children(events: ReturnType<typeof useModuleReference>): ReactNode }) {
  return children(useModuleReference(moduleId));
}
