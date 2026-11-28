import { useEffect, useEffectEvent, useRef } from 'react';
import type { TerminalTarget } from '../../shared/desktop-api';
import type { AlertSource } from '../../shared/pi-alerts';
import { activateModule, addModule, findZone, type ZoneModule } from '../layout/zone-tree';
import type { ZoneLayoutState } from '../layout/use-zone-layout';

export type PiSourceTarget = Extract<TerminalTarget, { kind: 'alert-source' | 'inbox-source' | 'conversation-source' }>;
export type PiSourceNavigation = { source: AlertSource; target: PiSourceTarget; live: boolean };
type Destination<Module> = { matches(entry: ZoneModule<Module>): boolean; create(): ZoneModule<Module> };

export function usePiSource<Module, State extends ZoneLayoutState<Module>>(
  active: boolean, navigation: PiSourceNavigation | undefined, layout: State,
  setLayout: (update: (current: State) => State) => void,
  destination: (navigation: PiSourceNavigation) => Destination<Module> | undefined,
  focus: (id: string) => void,
) {
  const consumed = useRef<PiSourceNavigation>(undefined);
  const show = useEffectEvent((request: PiSourceNavigation) => {
    const target = destination(request);
    if (!target) return;
    const existing = findZone(layout.tree, ({ modules }) => modules.some(target.matches));
    const zone = existing ?? findZone(layout.tree, ({ id }) => id === layout.maximizedZone) ?? findZone(layout.tree, () => true);
    if (!zone) return;
    const module = existing?.modules.find(target.matches) ?? target.create();
    setLayout(current => ({ ...current, maximizedZone: current.maximizedZone === zone.id ? zone.id : undefined,
      tree: existing ? activateModule(current.tree, zone.id, module.id) : addModule(current.tree, zone.id, module) }));
    if (request.live) focus(module.id);
  });
  useEffect(() => {
    if (!active || !navigation || navigation === consumed.current) return;
    consumed.current = navigation;
    show(navigation);
  }, [active, navigation]);
}
