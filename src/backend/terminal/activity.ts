import { StringDecoder } from 'node:string_decoder';
import type { AgentActivity, AgentState } from '../../shared/desktop-api';
import { frame, HerdrConnection } from './herdr';

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function activityFromReport(report: Record<string, unknown>): AgentActivity {
  const status = record(report.status);
  const state: AgentState = report.state === 'finished' ? 'exited'
    : report.state === 'lost' ? 'unknown'
    : status.state === 'working' || status.state === 'done' || status.state === 'blocked' || status.state === 'idle' || status.state === 'error' ? status.state : 'unknown';
  const isQuestion = ({ state, kind }: Record<string, unknown>) => state === 'blocked' && kind === 'question';
  const records = Object.entries(record(report.records));
  const question = state !== 'exited' && report.state !== 'lost' && (isQuestion(status) || records.some(([, value]) => isQuestion(record(value))));
  const questionId = question && records.find(([id, value]) => /^wq-[a-f0-9]{24}$/.test(id) && isQuestion(record(value)))?.[0];
  return questionId ? { state, question, questionId } : { state, question };
}

export function watchAgent(coreId: string, address: string, publish: (activity: AgentActivity, live: boolean, available?: boolean) => void, setPid: (pid: number | undefined) => void, coreMismatch?: () => void): () => void {
  let created: number | undefined;
  let turn: number | undefined;
  let current: AgentActivity = { state: 'unknown', question: false };
  const counter = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

  function report(activity: AgentActivity, live: boolean, available = true) {
    current = activity;
    const completionId = activity.state === 'done' && created !== undefined && turn !== undefined
      ? `${address}:${created}:${turn}` : undefined;
    publish({ ...activity, completionId }, live, available);
    if (activity.state === 'exited') stop();
  }
  function snapshot(value: Record<string, unknown>) {
    const { pid } = value;
    setPid(value.state !== 'finished' && value.state !== 'lost' && typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 0 ? pid : undefined);
    created = counter(value.created_ms);
    turn = counter(value.turn);
    report(activityFromReport(value), false, value.state !== 'lost');
  }
  const stop = watchTerminalEvents({ terminal: address }, {
    snapshot: (terminals) => snapshot(terminals.find((entry) => entry.address === address) ?? { state: 'finished' }),
    event: ({ terminal, type, data }) => {
      if (terminal !== address) return;
      if (type === 'status') {
        const activity = activityFromReport(data);
        // Herdr sends the new turn number separately, after leaving 'working'.
        if (current.state === 'working' && activity.state !== 'working') turn = undefined;
        report(activity, true, data.state !== 'lost');
      } else if (type === 'turn') {
        turn = counter(data.turn);
        if (current.state === 'done') report(current, false);
      } else if (type === 'restarted' || type === 'created') snapshot(data);
      else if (type === 'finished' || type === 'removed' || type === 'lost') snapshot({ state: type === 'lost' ? 'lost' : 'finished' });
    },
    disconnected: () => { setPid(undefined); publish({ state: 'unknown', question: false }, false, false); },
    coreMismatch,
  }, coreId);
  return stop;
}

export function watchTerminalEvents(filter: { terminal: string } | { labels: Record<string, string> }, callbacks: {
  snapshot(terminals: Record<string, unknown>[]): void;
  event(event: { terminal: unknown; type: unknown; data: Record<string, unknown> }): void;
  disconnected?(): void;
  coreMismatch?(): void;
}, coreId?: string): () => void {
  let stopped = false;
  let peer: HerdrConnection | undefined;
  let retry: NodeJS.Timeout | undefined;
  let heartbeat: NodeJS.Timeout | undefined;

  function stop() {
    stopped = true;
    clearTimeout(retry);
    clearTimeout(heartbeat);
    peer?.close();
  }

  function disconnected() {
    clearTimeout(heartbeat);
    clearTimeout(retry);
    if (stopped) return;
    callbacks.disconnected?.();
    retry = setTimeout(() => void connect(), 1500).unref();
  }

  async function connect() {
    try {
      const connection = await HerdrConnection.connect();
      if (stopped) { connection.close(); return; }
      peer = connection;
      if (coreId !== undefined && coreId !== connection.coreId) {
        stop();
        if (callbacks.coreMismatch) callbacks.coreMismatch();
        else callbacks.disconnected?.();
        return;
      }
      connection.onClose = disconnected;
      function armHeartbeat() {
        clearTimeout(heartbeat);
        heartbeat = setTimeout(() => connection.close(new Error('Terminal activity subscription timed out.')), 40_000);
        heartbeat.unref();
      }
      let seq = -1;
      function snapshot(payload: Record<string, unknown>) {
        if (typeof payload.seq !== 'number' || !Array.isArray(payload.terminals)) throw new Error('Invalid terminal activity snapshot.');
        seq = payload.seq;
        callbacks.snapshot(payload.terminals.map(record));
      }
      function receive(line: string) {
        const message = record(JSON.parse(line));
        const params = record(message.params);
        if (message.method === 'missed') { snapshot(params); return; }
        if (message.method !== 'event' || typeof params.seq !== 'number' || params.seq <= seq) return;
        seq = params.seq;
        callbacks.event({ terminal: params.terminal, type: params.type, data: record(params.data) });
      }
      // The channel is a byte stream of newline-delimited notifications, not one JSON message per frame.
      const decoder = new StringDecoder('utf8');
      let pending = '';
      let channel: number | undefined;
      const early: { channel: number; kind: number; bytes: Buffer }[] = [];
      function onFrame(id: number, kind: number, bytes: Buffer) {
        if (channel === undefined) { early.push({ channel: id, kind, bytes }); return; }
        if (id !== channel) return;
        if (kind === frame.close) { connection.close(new Error('Terminal activity subscription closed.')); return; }
        if (kind !== frame.data) return;
        pending += decoder.write(bytes);
        let start = 0;
        for (let end = pending.indexOf('\n'); end >= 0 && !stopped; end = pending.indexOf('\n', start)) {
          const line = pending.slice(start, end).trim();
          if (line) receive(line);
          start = end + 1;
        }
        pending = pending.slice(start);
        if (pending.length > 16 * 1024 * 1024) throw new Error('Terminal notification exceeds the frame limit.');
        if (!stopped) {
          armHeartbeat();
          const credit = Buffer.alloc(4);
          credit.writeUInt32LE(bytes.length);
          connection.send(channel, frame.credit, credit);
        }
      }
      connection.onFrame = onFrame;
      const result = await connection.call('events.subscribe', filter);
      if (stopped) return;
      if (typeof result.channel !== 'number' || !Number.isInteger(result.channel) || result.channel < 1 || result.channel > 0xffffffff) {
        throw new Error('Missing terminal activity channel.');
      }
      channel = result.channel;
      snapshot(result);
      if (stopped) return;
      armHeartbeat();
      for (const event of early) {
        if (stopped) break;
        onFrame(event.channel, event.kind, event.bytes);
      }
    } catch {
      if (stopped) return;
      if (peer) {
        peer.onClose = () => {};
        peer.close();
      }
      disconnected();
    }
  }
  void connect();
  return stop;
}
