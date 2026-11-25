import { randomUUID } from 'node:crypto';
import { alertLevels, type AlertInput, type AlertSource, type PiAlert, type PiAlertsSnapshot } from '../shared/pi-alerts';

export function createPiAlerts(root: string, limit = 100) {
  const entries = new Map<string, { alert: PiAlert; group?: string }>();
  const groups = new Map<string, string>();
  let revision = 0;
  let open: PiAlertsSnapshot['open'];

  function snapshot(): PiAlertsSnapshot {
    return { root, revision, alerts: [...entries.values()].map(({ alert }) => alert).reverse(), open };
  }

  return {
    snapshot,
    get: (id: string) => entries.get(id)?.alert,
    report(source: AlertSource, { key, ...input }: AlertInput) {
      const group = key && JSON.stringify([source.coreId, source.address, key]);
      const id = (group && groups.get(group)) || randomUUID();
      const previous = entries.get(id)?.alert;
      const announce = !previous || alertLevels.indexOf(input.level) > alertLevels.indexOf(previous.level);
      const alert: PiAlert = { ...input, id, source, updatedAt: Date.now(), count: (previous?.count ?? 0) + 1,
        unread: announce || !!previous?.unread };
      entries.delete(id);
      entries.set(id, { alert, group });
      if (group) groups.set(group, id);
      if (entries.size > limit) {
        const oldest = entries.keys().next().value!;
        const oldGroup = entries.get(oldest)?.group;
        if (oldGroup) groups.delete(oldGroup);
        entries.delete(oldest);
        if (open?.id === oldest) open = undefined;
      }
      revision++;
      return { snapshot: snapshot(), announce: announce ? alert : undefined };
    },
    markRead(id?: string) {
      let changed = false;
      for (const entry of entries.values()) {
        if (!entry.alert.unread || (id !== undefined && entry.alert.id !== id)) continue;
        entry.alert = { ...entry.alert, unread: false };
        changed = true;
      }
      if (changed) revision++;
      return changed ? snapshot() : undefined;
    },
    requestOpen(id: string) {
      if (!entries.has(id)) return;
      open = { id, sequence: ++revision };
      return snapshot();
    },
    consumeOpen(id: string) {
      if (open?.id !== id) return;
      open = undefined;
      revision++;
      return snapshot();
    },
  };
}
