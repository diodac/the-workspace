import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TerminalContext } from '../../shared/desktop-api';
import { preparePiRestart, preparePiSleep, readPiViewState, snapshotPiHistory } from './pi-channel';
import type { InboxConversation } from './pi-inbox-state';
import { readPiSavedLeaf, readPiSleepPoint, verifyPiSleepPoint, type PiSleepPoint } from './pi-sleep-store';

export type PiRestartPlan = { method: 'restart' | 'legacy-sleep' | 'legacy-terminate'; point: PiSleepPoint };
export type RestartConfirmation = (legacyTermination: boolean) => Promise<boolean>;
export type FindRestartConversation = (sessionId: string) => Promise<InboxConversation | undefined>;

export async function planPiRestart(channel: string, context: TerminalContext, cwd: string, findConversation?: FindRestartConversation): Promise<PiRestartPlan> {
  const current = await preparePiRestart(channel);
  const old = current ? undefined : await preparePiSleep(channel);
  const point = current ?? old;
  if (point) {
    if (point.cwd !== cwd) throw new Error('The saved Pi conversation belongs to a different directory.');
    await verifyPiSleepPoint(point);
    return { point, method: current ? 'restart' : 'legacy-sleep' };
  }

  // Older extensions may veto sleep for harmless terminal input and cannot report
  // a draft. Only offer explicit termination if both the active ID and branch are
  // verifiably saved. Never try to type a command into an editor we cannot inspect.
  const { sessionId, apps } = await readPiViewState(channel);
  if (apps.length) throw new Error('Close the open MCP App before restarting Pi.');
  const record = sessionId && await findConversation?.(sessionId);
  if (!record || record.sessionId !== sessionId || (context.kind === 'task'
    ? record.taskId !== context.id || record.tabId !== undefined : record.taskId !== undefined || record.tabId !== context.id)) {
    throw new Error('This older Pi has no verified saved conversation for this tab. The process was not stopped.');
  }
  const directory = await mkdtemp(join(tmpdir(), 'workspace-pi-restart-'));
  try {
    const snapshot = join(directory, 'branch.jsonl');
    await snapshotPiHistory(channel, sessionId, snapshot);
    const leafId = await readPiSavedLeaf(snapshot, { sessionId, cwd });
    const saved = readPiSleepPoint({ sessionId, cwd, leafId, sessionFile: record.sessionFile, title: record.title });
    if (!saved) throw new Error('The saved Pi conversation reference is invalid.');
    await verifyPiSleepPoint(saved);
    return { point: saved, method: 'legacy-terminate' };
  } finally { await rm(directory, { recursive: true, force: true }).catch(() => {}); }
}

export function sameRestartPlan(a: PiRestartPlan, b: PiRestartPlan) {
  return a.method === b.method && a.point.sessionId === b.point.sessionId && a.point.sessionFile === b.point.sessionFile
    && a.point.cwd === b.point.cwd && a.point.leafId === b.point.leafId;
}
