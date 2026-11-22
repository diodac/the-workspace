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
  const question = state !== 'exited' && report.state !== 'lost' && [status, ...Object.values(record(report.records)).map(record)]
    .some(({ state, kind }) => state === 'blocked' && kind === 'question');
  return { state, question };
}

export function trackCompletedTurn() {
  let working = false;
  return (activity: AgentActivity, live: boolean): boolean => {
    if (activity.state === 'working') working = true;
    else if (activity.state !== 'blocked') {
      const completed = working && live && activity.state === 'done';
      working = false;
      return completed;
    }
    return false;
  };
}

export function watchAgent(coreId: string, address: string, publish: (activity: AgentActivity, live: boolean) => void, setPid: (pid: number | undefined) => void): () => void {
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

  function publishReport(report: Record<string, unknown>, live = false) {
    const activity = activityFromReport(report);
    publish(activity, live);
    if (activity.state === 'exited') stop();
  }

  function trackPid(report: Record<string, unknown>) {
    const pid = report.pid;
    setPid(report.state !== 'finished' && report.state !== 'lost' && typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 0 ? pid : undefined);
  }

  function disconnected() {
    clearTimeout(heartbeat);
    clearTimeout(retry);
    if (stopped) return;
    setPid(undefined);
    publish({ state: 'unknown', question: false }, false);
    retry = setTimeout(() => void connect(), 1500);
    retry.unref();
  }

  async function connect() {
    try {
      const connection = await HerdrConnection.connect();
      if (stopped) { connection.close(); return; }
      peer = connection;
      if (coreId !== connection.coreId) {
        publish({ state: 'unknown', question: false }, false);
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
        trackPid(terminal ?? {});
        publishReport(terminal ?? { state: 'finished' });
      }
      function receive(line: string) {
        const message = record(JSON.parse(line));
        const params = record(message.params);
        if (message.method === 'missed') { snapshot(params); return; }
        if (message.method !== 'event' || typeof params.seq !== 'number' || params.seq <= seq) return;
        seq = params.seq;
        if (params.terminal !== address) return;
        const data = record(params.data);
        if (params.type === 'status') publishReport(data, true);
        else if (params.type === 'restarted' || params.type === 'created') {
          trackPid(data);
          publishReport(data);
        } else if (params.type === 'finished' || params.type === 'removed' || params.type === 'lost') {
          setPid(undefined);
          publishReport({ state: params.type === 'lost' ? 'lost' : 'finished' });
        }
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
