import { randomUUID } from 'node:crypto';
import type { AlertSource } from '../shared/pi-alerts';
import { inboxKey, type InboxSourceFact } from './inbox';

export type PiInboxObservation = { source: AlertSource; available: boolean; question: boolean; questionId?: string };

export function createPiInboxSource() {
  // Older question reports have no occurrence ID. Separate them when a clear is observed.
  const known = new Map<string, { open: boolean; fallback: string }>();
  return (observations: readonly PiInboxObservation[]): InboxSourceFact[] => {
    const seen = new Set<string>();
    const facts = observations.map(({ source, available, question, questionId }): InboxSourceFact => {
      const { coreId, address, session, context } = source;
      const id = inboxKey('pi-question', coreId, address, session.kind === 'pi-session' ? session.key : session.id);
      seen.add(id);
      if (!available) return { id, state: 'unavailable' };
      const previous = known.get(id);
      const fallback = previous?.open && !question ? randomUUID() : previous?.fallback ?? 'legacy';
      known.set(id, { open: question, fallback });
      if (!question) return { id, state: 'resolved' };
      return { state: 'needed', item: { id, version: inboxKey(id, questionId ?? fallback), provider: 'pi', title: 'Pi needs an answer',
        context: context.kind === 'workspace' ? 'General tab' : undefined, taskId: context.kind === 'task' ? context.id : undefined,
        destination: { kind: 'pi', source } } };
    });
    for (const id of known.keys()) if (!seen.has(id)) known.delete(id);
    return facts;
  };
}
