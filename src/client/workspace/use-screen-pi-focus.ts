import { useEffect, useEffectEvent } from 'react';
import { findZone } from '../layout/zone-tree';
import type { ZoneTree } from '../layout/zone-tree';

export function useScreenPiFocus<Module>(active: boolean, tree: ZoneTree<Module>, maximizedZone: string | undefined,
  isPi: (value: Module) => boolean, requestFocus: (moduleId: string | undefined) => void) {
  const focusFirstVisiblePi = useEffectEvent(() => {
    const zone = findZone(tree, ({ id, activeId, modules }) => (!maximizedZone || id === maximizedZone)
      && modules.some((module) => module.id === activeId && isPi(module.value)));
    requestFocus(zone?.activeId);
  });

  useEffect(() => {
    if (active) focusFirstVisiblePi();
  }, [active]);
}
