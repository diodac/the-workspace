import { useState } from 'react';
import { isTerminalKey, type SessionActivity } from '../../shared/desktop-api';
import type { PiHistoryRef } from '../../shared/pi-history';
import { isPiLinkId } from '../../shared/workspace-links';
import { findZone, type ModuleState, type ZoneModule, type ZoneTree } from '../layout/zone-tree';

const historyPrefix = 'pi-history:';
export type PiHistoryModule = `${typeof historyPrefix}${string}`;
export const isPiHistoryModule = (value: unknown): value is PiHistoryModule => typeof value === 'string' && value.startsWith(historyPrefix) && isTerminalKey(value.slice(historyPrefix.length));
const sourceModuleId = (value: unknown) => isPiHistoryModule(value) ? value.slice(historyPrefix.length) : undefined;

function savedSessionId(state: unknown) {
  const id = state && typeof state === 'object' && 'sessionId' in state ? state.sessionId : undefined;
  return isPiLinkId(id) ? id : undefined;
}

export function decodePiHistoryState(value: unknown, state: unknown): ModuleState | undefined {
  const sessionId = isPiHistoryModule(value) ? savedSessionId(state) : undefined;
  return sessionId ? { sessionId } : undefined;
}

export type HistoryView = { sourceId: string; state: ModuleState; sessionId: string; attachment?: string; unavailable?: string; completionId?: string };

export function usePiHistoryModules<M>(tree: ZoneTree<M>, showPreview: (sourceId: string, value: PiHistoryModule, options: { state: ModuleState }) => void,
  agents: readonly SessionActivity[] | undefined, matchesAgent: (module: ZoneModule<M>, agent: SessionActivity) => boolean) {
  const [connections, setConnections] = useState<ReadonlyMap<string, PiHistoryRef>>(() => new Map());
  function connectionChanged(sourceId: string, ref?: PiHistoryRef) {
    setConnections((current) => {
      const previous = current.get(sourceId);
      if (previous?.attachment === ref?.attachment && previous?.sessionId === ref?.sessionId) return current;
      const next = new Map(current);
      if (ref) next.set(sourceId, ref);
      else next.delete(sourceId);
      return next;
    });
  }
  function open(sourceId: string, ref: PiHistoryRef) {
    connectionChanged(sourceId, ref);
    showPreview(sourceId, `${historyPrefix}${sourceId}`, { state: { sessionId: ref.sessionId } });
  }
  function viewFor(value: PiHistoryModule, state: ModuleState | undefined): HistoryView | undefined {
    const sourceId = sourceModuleId(value);
    const sessionId = savedSessionId(state);
    if (!sourceId || !state || !sessionId) return;
    const matchesSource = ({ id }: ZoneModule<M>) => id === sourceId;
    const source = findZone(tree, ({ modules }) => modules.some(matchesSource))?.modules.find(matchesSource);
    const connection = source && connections.get(sourceId);
    const attachment = connection?.sessionId === sessionId ? connection.attachment : undefined;
    return { sourceId, state, sessionId, attachment,
      unavailable: !source ? 'The source Pi tab is no longer open.' : !connection ? 'Waiting for the source Pi session…'
        : !attachment ? 'The source Pi is showing a different conversation.' : undefined,
      completionId: attachment && source ? agents?.findLast((agent) => matchesAgent(source, agent))?.activity.completionId : undefined,
    };
  }
  return { open, viewFor, sourceModuleId, connectionChanged };
}
