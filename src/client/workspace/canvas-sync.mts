import type { CanvasFileName, CanvasPosition, CanvasPositions, CanvasSnapshot } from '../../shared/canvas.mts';

type Snapshot = CanvasSnapshot | null;
type Move = { from: CanvasPosition; to: CanvasPosition };
type CanvasTransport = {
  read: () => Promise<Snapshot>;
  write: (revision: string, patch: CanvasPositions) => Promise<CanvasSnapshot>;
  watch?: (changed: () => void) => () => void;
};

export type CanvasSyncState = {
  canvas?: Snapshot;
  dragging: boolean;
  loading: boolean;
  saving: boolean;
  unsaved: boolean;
  diskPending: boolean;
  readError?: unknown;
  saveError?: unknown;
  notice: string;
};
export const initialCanvasState: CanvasSyncState = {
  dragging: false, loading: false, saving: false, unsaved: false, diskPending: false, notice: '',
};

type Listener = (state: CanvasSyncState) => void;
const samePosition = (a: CanvasPosition, b: CanvasPosition) => a.x === b.x && a.y === b.y;

function mergePositions(latest: CanvasPositions, moves: ReadonlyMap<string, Move>): CanvasPositions {
  const patch: CanvasPositions = {};
  const conflicts: string[] = [];
  for (const [id, { from, to }] of moves) {
    if (!Object.hasOwn(latest, id)) conflicts.push(`${id} was deleted on disk`);
    else if (samePosition(latest[id], to)) continue;
    else if (!samePosition(latest[id], from)) conflicts.push(`${id} was moved to a different position on disk`);
    else patch[id] = to;
  }
  if (conflicts.length) throw new Error(`Canvas conflict: ${conflicts.join('; ')}. Your positions are still in the draft; nothing was saved.`);
  return patch;
}

export function createCanvasSync(transport: CanvasTransport, onIdle?: () => void) {
  const listeners = new Set<Listener>();
  const moves = new Map<string, Move>();
  let inFlight: ReadonlyMap<string, Move> | undefined;
  let state = initialCanvasState;
  // The last acknowledged snapshot can advance while the displayed draft is protected.
  let known: Snapshot | undefined;
  let dragOwner: object | undefined;
  let stopWatch: (() => void) | undefined;
  let watchQueued = false;
  let watchReading = false;
  let watchGeneration = 0;

  function publish(update: Partial<CanvasSyncState>) {
    state = { ...state, ...update };
    for (const listener of listeners) listener(state);
  }

  function fenceWatch() {
    watchGeneration++;
    if (watchReading) watchQueued = true;
  }

  function diskChanged() {
    watchGeneration++;
    watchQueued = true;
    void readWatch();
  }

  async function readWatch() {
    if (!listeners.size || state.loading || inFlight || watchReading || !watchQueued) return;
    watchReading = true;
    watchQueued = false;
    const generation = watchGeneration;
    try {
      const snapshot = await transport.read();
      if (generation !== watchGeneration || !listeners.size) return;
      const changed = known === undefined || snapshot?.revision !== known?.revision;
      if (changed && (dragOwner || moves.size)) publish({ diskPending: true, readError: undefined });
      else if (changed) {
        known = snapshot;
        publish({ canvas: known, diskPending: false, readError: undefined, notice: 'Updated from disk.' });
      } else publish({ diskPending: false, readError: undefined });
    } catch (error) {
      if (generation === watchGeneration && listeners.size) publish({ readError: error || 'Unknown read error.' });
    } finally {
      watchReading = false;
      void readWatch();
    }
  }

  function pump() {
    if (state.loading || inFlight) return;
    if (!dragOwner && moves.size && !state.saveError) { void autosave(); return; }
    void readWatch();
    if (!listeners.size && !moves.size) onIdle?.();
  }

  async function autosave() {
    const batch = new Map(moves);
    inFlight = batch;
    fenceWatch();
    publish({ saving: true, notice: '' });
    try {
      const latest = await transport.read();
      if (!latest) throw new Error('The canvas file was removed from disk. Your positions are still in the draft.');
      const patch = mergePositions(latest.diagram.layout, batch);
      // Even an identical move goes through the revision check and lock in the writer.
      const saved = await transport.write(latest.revision, patch);
      const merged = latest.revision !== known?.revision;
      known = saved;
      for (const [id, sent] of batch) {
        const queued = moves.get(id)!;
        const position = saved.diagram.layout[id];
        if (queued === sent || samePosition(queued.to, position)) moves.delete(id);
        else moves.set(id, { from: position, to: queued.to });
      }
      // Only rebase the nodes in this batch; other queued moves still use what the user saw.
      publish({
        ...(!dragOwner && !moves.size ? { canvas: known } : {}),
        unsaved: moves.size > 0,
        diskPending: false,
        readError: undefined,
        notice: merged ? 'Autosaved and merged disk changes.' : 'Autosaved.',
      });
    } catch (error) {
      publish({ saveError: error || 'Unknown write error.' });
    } finally {
      inFlight = undefined;
      publish({ saving: false });
      pump();
    }
  }

  function commit(positions: CanvasPositions) {
    const canvas = state.canvas;
    if (!canvas) return;
    const layout = { ...canvas.diagram.layout };
    let changed = false;
    for (const [id, to] of Object.entries(positions)) {
      if (!Object.hasOwn(layout, id) || samePosition(layout[id], to)) continue;
      const from = moves.get(id)?.from ?? layout[id];
      // A reversal must survive until an in-flight write that could move this node has settled.
      if (samePosition(from, to) && !inFlight?.has(id) && !state.saveError) moves.delete(id);
      else moves.set(id, { from, to });
      layout[id] = to;
      changed = true;
    }
    if (changed) publish({
      canvas: !moves.size ? known : { ...canvas, diagram: { ...canvas.diagram, layout } },
      unsaved: moves.size > 0,
      ...(!moves.size ? { saveError: undefined } : {}),
      notice: '',
    });
  }

  async function reload(request: () => Promise<Snapshot>, notice: string, discard = false) {
    if (state.loading || inFlight || dragOwner || (moves.size && !discard)) return;
    fenceWatch();
    publish({ loading: true, readError: undefined, notice: '' });
    try {
      known = await request();
      moves.clear();
      publish({ canvas: known, unsaved: false, diskPending: false, saveError: undefined, notice });
    } catch (error) {
      publish({ readError: error || 'Unknown read error.' });
    } finally {
      publish({ loading: false });
      pump();
    }
  }

  function connect(listener: Listener) {
    const owner = {};
    const first = listeners.size === 0;
    listeners.add(listener);
    listener(state);
    if (first) {
      stopWatch = transport.watch?.(diskChanged);
      if (state.canvas === undefined) void reload(transport.read, '');
      else diskChanged();
    }

    function finishDrag(positions: CanvasPositions = {}) {
      if (dragOwner !== owner) return;
      dragOwner = undefined;
      commit(positions);
      // Reconcile an acknowledgement deferred during the drag, even if the drag was a no-op.
      publish({ dragging: false, ...(!moves.size && !inFlight ? { canvas: known } : {}) });
      if (state.diskPending) watchQueued = true;
      pump();
    }

    return {
      startDrag() {
        if (!listeners.has(listener) || !state.canvas || state.loading || dragOwner) return false;
        dragOwner = owner;
        publish({ dragging: true });
        return true;
      },
      finishDrag,
      move(positions: CanvasPositions) {
        if (!listeners.has(listener) || state.loading || dragOwner) return;
        commit(positions);
        if (!moves.size && state.diskPending) watchQueued = true;
        pump();
      },
      retry() {
        if (!listeners.has(listener) || !state.saveError || dragOwner || inFlight || state.loading) return;
        publish({ saveError: undefined });
        pump();
      },
      refresh(discard = false) {
        if (listeners.has(listener)) return reload(transport.read, 'Refreshed from disk.', discard);
      },
      close() {
        if (!listeners.delete(listener)) return;
        if (!listeners.size) {
          stopWatch?.();
          stopWatch = undefined;
          fenceWatch();
        }
        finishDrag();
        pump();
      },
    };
  }

  return { connect };
}

// In-flight saves and failed drafts outlive switching documents or closing a view.
export function createCanvasSessions(transportFor: (root: string, taskId: string, file: CanvasFileName) => CanvasTransport) {
  const sessions = new Map<string, ReturnType<typeof createCanvasSync>>();
  return {
    connect(root: string, taskId: string, file: CanvasFileName, listener: Listener) {
      const key = JSON.stringify([root, taskId, file]);
      let session = sessions.get(key);
      if (!session) {
        const created = createCanvasSync(transportFor(root, taskId, file), () => {
          if (sessions.get(key) === created) sessions.delete(key);
        });
        sessions.set(key, created);
        session = created;
      }
      return session.connect(listener);
    },
  };
}
