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
  const question = state !== 'exited' && report.state !== 'lost' && [status, ...Object.values(record(report.records)).map(record)]
    .some(({ state, kind }) => state === 'blocked' && kind === 'question');
  return { state, question };
}

export function watchAgent(coreId: string, address: string, publish: (activity: AgentActivity) => void): () => void {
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

  function publishReport(report: Record<string, unknown>) {
    const activity = activityFromReport(report);
    publish(activity);
    if (activity.state === 'exited') stop();
  }

  function disconnected() {
    clearTimeout(heartbeat);
    clearTimeout(retry);
    if (stopped) return;
    publish({ state: 'unknown', question: false });
    retry = setTimeout(() => void connect(), 1500);
    retry.unref();
  }

  async function connect() {
    try {
      const connection = await HerdrConnection.connect();
      if (stopped) { connection.close(); return; }
      peer = connection;
      if (coreId !== connection.coreId) {
        publish({ state: 'unknown', question: false });
        stop();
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
        const terminal = payload.terminals.map(record).find((entry) => entry.address === address);
        publishReport(terminal ?? { state: 'finished' });
      }
      function receive(bytes: Buffer) {
        const message = record(JSON.parse(bytes.toString()));
        const params = record(message.params);
        if (message.method === 'missed') { snapshot(params); return; }
        if (message.method !== 'event' || typeof params.seq !== 'number' || params.seq <= seq) return;
        seq = params.seq;
        if (params.terminal !== address) return;
        const data = record(params.data);
        if (params.type === 'status' || params.type === 'restarted' || params.type === 'created') publishReport(data);
        else if (params.type === 'finished' || params.type === 'removed') publishReport({ state: 'finished' });
        else if (params.type === 'lost') publishReport({ state: 'lost' });
      }
      let channel: number | undefined;
      const early: { channel: number; kind: number; bytes: Buffer }[] = [];
      function onFrame(id: number, kind: number, bytes: Buffer) {
        if (channel === undefined) { early.push({ channel: id, kind, bytes }); return; }
        if (id !== channel) return;
        if (kind === frame.close) { connection.close(new Error('Terminal activity subscription closed.')); return; }
        if (kind !== frame.data) return;
        receive(bytes);
        if (!stopped) {
          armHeartbeat();
          const credit = Buffer.alloc(4);
          credit.writeUInt32LE(bytes.length);
          connection.send(channel, frame.credit, credit);
        }
      }
      connection.onFrame = onFrame;
      const result = await connection.call('events.subscribe', { terminal: address });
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
