import { useCallback } from 'react';
import type { ScreenTabColor } from '../../shared/screen-tabs';
import { activateModule, addModule, closeModule, closeZone, colorModule, createZone, findZone, moveModule, renameModule, reorderModule, resizeSplit, setModuleState, splitZone } from './zone-tree';
import type { ModuleState, SplitDirection, SplitPlacement, ZoneTree } from './zone-tree';

export type ZoneLayoutState<Module> = { tree: ZoneTree<Module>; maximizedZone?: string };

export function useZoneLayout<Module, State extends ZoneLayoutState<Module>>(setLayout: (update: (current: State) => State) => void) {
  const setTree = useCallback((update: (tree: ZoneTree<Module>) => ZoneTree<Module>) => {
    setLayout((current) => {
      const tree = update(current.tree);
      return tree === current.tree ? current : { ...current, tree };
    });
  }, [setLayout]);
  const setMaximizedZone = useCallback((id?: string) => {
    setLayout((current) => current.maximizedZone === id ? current : { ...current, maximizedZone: id });
  }, [setLayout]);

  function close(moduleId: string) {
    setLayout((current) => {
      const zone = findZone(current.tree, ({ modules }) => modules.some(({ id }) => id === moduleId));
      if (!zone) return current;
      return { ...current, tree: closeModule(current.tree, zone.id, moduleId),
        maximizedZone: current.maximizedZone === zone.id && zone.modules.length === 1 ? undefined : current.maximizedZone };
    });
  }

  return {
    setTree, setMaximizedZone, close,
    saveModuleState: (id: string, state?: ModuleState) => setTree((tree) => setModuleState(tree, id, state)),
    controls: {
      onToggleMaximize: (id: string) => setLayout((current) => ({ ...current, maximizedZone: current.maximizedZone === id ? undefined : id })),
      onSplit: (id: string, direction: SplitDirection, placement: SplitPlacement) => {
        const newId = crypto.randomUUID();
        setTree((current) => splitZone(current, id, direction, newId, { placement, keepWhenEmpty: true }));
      },
      onResize: (id: string, ratio: number) => setTree((current) => resizeSplit(current, id, ratio)),
      onCloseZone: (id: string) => setTree((current) => closeZone(current, id) ?? createZone(id)),
      onCloseModule: (_zoneId: string, moduleId: string) => close(moduleId),
      onActivateModule: (zoneId: string, moduleId: string) => setTree((current) => activateModule(current, zoneId, moduleId)),
      onColorModule: (moduleId: string, color?: ScreenTabColor) => setTree((current) => colorModule(current, moduleId, color)),
      onRenameModule: (moduleId: string, title?: string) => setTree((current) => renameModule(current, moduleId, title)),
      onMoveModule: (sourceId: string, moduleId: string, destinationId: string) => setTree((current) => moveModule(current, sourceId, moduleId, destinationId)),
      onReorderModule: (zoneId: string, moduleId: string, targetId: string, placement: SplitPlacement) =>
        setTree((current) => reorderModule(current, zoneId, moduleId, targetId, placement)),
    },
    showPreview: (sourceModuleId: string | undefined, value: Module, { automatic = false, beside = false, newInstanceId, state, matchState, fallbackToFirst = false }: {
      automatic?: boolean; beside?: boolean; newInstanceId?: string; state?: ModuleState; matchState?(state?: ModuleState): boolean; fallbackToFirst?: boolean;
    } = {}) => {
      const previewId = newInstanceId ?? crypto.randomUUID();
      const focusedZone = automatic ? document.activeElement?.closest<HTMLElement>('[data-zone-id]')?.dataset.zoneId : undefined;
      setLayout((current) => {
        const matches = (module: { value: Module; state?: ModuleState }) => module.value === value && (matchState?.(module.state) ?? true);
        const zone = newInstanceId ? undefined : findZone(current.tree, ({ modules }) => modules.some(matches));
        const preview = zone?.modules.find(matches);
        const isSource = ({ modules }: ReturnType<typeof createZone<Module>>) => sourceModuleId === undefined || modules.some(({ id }) => id === sourceModuleId);
        let { tree } = current;
        if (zone && preview) {
          if (beside && isSource(zone)) {
            // A preview dragged into the terminal's zone must not cover the
            // conversation when the next link is activated.
            tree = closeModule(tree, zone.id, preview.id);
          } else {
            if (state) tree = setModuleState(tree, preview.id, state);
            return automatic ? (tree === current.tree ? current : { ...current, tree })
              : { ...current, maximizedZone: undefined, tree: activateModule(tree, zone.id, preview.id) };
          }
        }
        const source = findZone(tree, isSource) ?? (fallbackToFirst ? findZone(tree, () => true) : undefined);
        if (!source) return current;
        const rightZone = tree.kind === 'split' && tree.direction === 'side-by-side' && tree.first === source && tree.second.kind === 'zone'
          ? tree.second : undefined;
        const destination = rightZone ? tree : splitZone(tree, source.id, 'side-by-side', previewId);
        return { ...current, maximizedZone: automatic ? current.maximizedZone : undefined,
          tree: addModule(destination, rightZone?.id ?? previewId, { id: previewId, value, ...(state && { state }) }, !rightZone || rightZone.id !== focusedZone) };
      });
    },
  };
}
