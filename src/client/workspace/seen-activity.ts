import { useCallback, useLayoutEffect, useMemo, useState } from 'react';
import type { SessionActivity } from '../../shared/desktop-api';
import { findZone } from '../layout/zone-tree';
import type { ZoneModule, ZoneTree } from '../layout/zone-tree';

const storageKey = (root: string) => `workspace-seen-completions:v1:${root}`;
const limit = 1024;

function readSeen(root?: string): Set<string> {
  if (root) {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(storageKey(root)) ?? '[]');
      if (Array.isArray(saved)) return new Set(saved.slice(-limit).filter((key): key is string => typeof key === 'string'));
    } catch { /* An unavailable local profile must not block the workspace. */ }
  }
  return new Set();
}

// Only the completed turn is acknowledged. Questions remain visible until answered.
export function useSeenActivity(root: string | undefined, reported: ReadonlyMap<string, readonly SessionActivity[]>) {
  const [seen, setSeen] = useState(() => readSeen(root));
  const acknowledge = useCallback((completionIds: readonly string[]) => {
    if (!completionIds.length) return;
    setSeen((current) => {
      const unseen = completionIds.filter((id) => !current.has(id));
      return unseen.length ? new Set([...new Set([...current, ...unseen])].slice(-limit)) : current;
    });
  }, []);
  useLayoutEffect(() => {
    if (root) {
      try { localStorage.setItem(storageKey(root), JSON.stringify([...seen])); }
      catch { /* Keep acknowledgements in memory for this window. */ }
    }
  }, [root, seen]);
  const activity = useMemo(() => new Map([...reported].map(([id, agents]) => [id, agents.map((agent): SessionActivity => {
    const { state, completionId } = agent.activity;
    return state === 'done' && completionId && seen.has(completionId)
      ? { ...agent, activity: { ...agent.activity, state: 'idle' } } : agent;
  })])), [reported, seen]);
  return { activity, acknowledge };
}

export function useCompletionAcknowledgements<Module>(active: boolean, agents: readonly SessionActivity[] | undefined,
  tree: ZoneTree<Module>, maximizedZone: string | undefined,
  matchesAgent: (module: ZoneModule<Module>, agent: SessionActivity) => boolean, onCompletionsSeen: (ids: readonly string[]) => void) {
  useLayoutEffect(() => {
    if (!active || !agents) return;
    const completed = agents.flatMap((agent) => {
      const { state, completionId } = agent.activity;
      if (state !== 'done' || !completionId) return [];
      const visible = findZone(tree, (zone) => (!maximizedZone || zone.id === maximizedZone)
        && zone.modules.some((module) => module.id === zone.activeId && matchesAgent(module, agent)));
      return visible ? [completionId] : [];
    });
    if (completed.length) onCompletionsSeen(completed);
  }, [active, agents, tree, maximizedZone, matchesAgent, onCompletionsSeen]);

  return function markAllReadFor(modules: readonly ZoneModule<Module>[]) {
    const ids = modules.flatMap(module => {
      const activity = agents?.findLast(agent => matchesAgent(module, agent))?.activity;
      return activity?.state === 'done' && activity.completionId ? [activity.completionId] : [];
    });
    return ids.length ? () => onCompletionsSeen(ids) : undefined;
  };
}
