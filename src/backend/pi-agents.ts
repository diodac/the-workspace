import { createHash } from 'node:crypto';
import type { AgentActivity } from '../shared/desktop-api';
import type { AlertSource } from '../shared/pi-alerts';
import { livePiLink } from '../shared/workspace-links';

export type OpenAgent = AlertSource & { title: string; activity: AgentActivity; parent?: string };

// A lookup handle, not a capability. Reapply the caller's scope on every request.
function handle(agent: AlertSource) {
  const key = agent.session.kind === 'subagent' ? agent.session.id : agent.session.key;
  return createHash('sha256').update(JSON.stringify([agent.coreId, agent.address, key])).digest('hex').slice(0, 12);
}

export function queryOpenAgents(caller: AlertSource, agents: OpenAgent[], input: unknown) {
  const invalid = () => new Error('Invalid Workspace agent query.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid();
  const { action, scope = 'current', query, id, offset = 0, limit = action === 'list' ? 30 : 10 } = input as Record<string, unknown>;
  if ((action !== 'list' && action !== 'search' && action !== 'info') || (scope !== 'current' && scope !== 'workspace')
    || typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 100
    || typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0
    || (action === 'search' && (typeof query !== 'string' || !query.trim() || query.length > 120))
    || (action === 'info' && (typeof id !== 'string' || !/^[a-f0-9]{12}$/.test(id)))) throw invalid();
  if (scope === 'workspace' && caller.session.kind === 'subagent') throw new Error('Subagents can only look up their own task.');
  const terms = action === 'search' ? String(query).normalize().toLowerCase().trim().split(/\s+/) : [];
  const sameContext = (agent: OpenAgent) => agent.context.kind === caller.context.kind && agent.context.id === caller.context.id;
  const candidates = agents.filter(agent => agent.coreId === caller.coreId && agent.address !== caller.address
    && (scope === 'workspace' || sameContext(agent)) && !['exited', 'sleeping'].includes(agent.activity.state));
  const self = agents.find(agent => agent.coreId === caller.coreId && agent.address === caller.address);
  function summary(agent: OpenAgent) {
    const relation = agent.parent === caller.address ? 'child' : self?.parent === agent.address ? 'parent'
      : agent.session.kind === 'subagent' ? 'subagent' : 'lead';
    return { id: handle(agent), title: agent.title.slice(0, 120), state: agent.activity.state, question: agent.activity.question || undefined,
      relation, context: scope === 'workspace' ? agent.context : undefined };
  }
  if (action === 'info') {
    const matching = candidates.filter(agent => handle(agent) === id);
    if (matching.length !== 1) throw new Error('No unique open agent in this scope. Search again.');
    const agent = matching[0];
    const result = summary(agent);
    const target = result.relation === 'child' && agent.session.kind === 'subagent' ? agent.session.id
      : result.relation === 'parent' ? 'parent' : undefined;
    const reference = livePiLink(agent);
    const peer = caller.session.kind === 'pi-session' && agent.session.kind === 'pi-session'
      && caller.context.kind === 'task' && agent.context.kind === 'task';
    return { ...result, reference, messageTarget: target, peerTarget: peer ? reference : undefined };
  }
  const matches = candidates.filter(agent => {
    const text = `${agent.title} ${agent.context.id}`.normalize().toLowerCase();
    return terms.every(term => text.includes(term));
  });
  const page = matches.slice(offset, offset + limit);
  return { agents: page.map(summary), total: matches.length, nextOffset: offset + page.length < matches.length ? offset + page.length : undefined };
}
