import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { TerminalColors } from '../../shared/desktop-api';
import { findExecutable } from './executable';

export const frame = { data: 0, credit: 1, close: 2, resize: 3, focus: 4, facts: 5 } as const;
export const herdrDisplay = ({ foreground, background, cursor }: TerminalColors) => ({ fg: foreground, bg: background, cursor });
const maxFrame = 16 * 1024 * 1024;
type Pending = { resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout };

export class HerdrConnection {
  #process: ChildProcessWithoutNullStreams;
  #buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  #framed = false;
  #sequence = 0;
  #pending = new Map<number, Pending>();
  #failure?: Error;
  #diagnostics = '';
  coreId = '';
  onFrame: (channel: number, kind: number, bytes: Buffer) => void = () => {};
  onClose: (error: Error) => void = () => {};

  private constructor(executable: string) {
    this.#process = spawn(executable, ['connect'], { stdio: 'pipe', windowsHide: true, env: { ...process.env, HC_TERMINAL_ID: undefined } });
    this.#process.stdout.on('data', (bytes: Buffer) => {
      try { this.#read(bytes); } catch (error) { this.close(error instanceof Error ? error : new Error(String(error))); }
    });
    this.#process.stderr.on('data', (bytes: Buffer) => { this.#diagnostics = (this.#diagnostics + bytes.toString()).slice(-2_000); });
    this.#process.on('error', (error) => this.close(error));
    this.#process.stdin.on('error', (error) => this.close(error));
    this.#process.on('close', () => this.close(new Error(this.#diagnostics.trim() || 'Connection to herdr-core closed.')));
  }

  static async connect(): Promise<HerdrConnection> {
    const executable = await findExecutable('hc', process.env.WORKSPACE_HC_BIN);
    const connection = new HerdrConnection(executable);
    try {
      const hello = await connection.call('hello', { generation: 1, framed: true });
      const id = (hello.core as { id?: unknown } | undefined)?.id;
      if (hello.framed !== true || hello.generation !== 1 || typeof id !== 'string') throw new Error('herdr-core does not support the required terminal protocol.');
      connection.coreId = id;
      return connection;
    } catch (error) {
      connection.close();
      throw error;
    }
  }

  async call(method: string, params: object): Promise<Record<string, unknown>> {
    if (this.#failure) throw this.#failure;
    const id = ++this.#sequence;
    const message = JSON.stringify({ jsonrpc: '2.0', id, method, params });
    const result = await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => this.close(new Error(`herdr-core did not respond to ${method}.`)), 12_000);
      this.#pending.set(id, { resolve, reject, timer });
      if (this.#framed) this.send(0, frame.data, Buffer.from(message));
      else this.#process.stdin.write(message + '\n');
    });
    if (!result || typeof result !== 'object') throw new Error(`Invalid herdr-core response to ${method}.`);
    return result as Record<string, unknown>;
  }

  send(channel: number, kind: number, data: Buffer = Buffer.alloc(0)): void {
    if (this.#failure) return;
    const header = Buffer.allocUnsafe(9);
    header.writeUInt32LE(channel, 0);
    header.writeUInt8(kind, 4);
    header.writeUInt32LE(data.length, 5);
    this.#process.stdin.write(Buffer.concat([header, data]));
  }

  close(error = new Error('Terminal connection closed.')): void {
    if (this.#failure) return;
    this.#failure = error;
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.#pending.clear();
    this.#process.kill();
    this.onClose(error);
  }

  #read(bytes: Buffer): void {
    this.#buffer = Buffer.concat([this.#buffer, bytes]);
    if (!this.#framed) {
      const line = this.#buffer.indexOf(10);
      if (line < 0) {
        if (this.#buffer.length > maxFrame) throw new Error('Invalid herdr-core handshake.');
        return;
      }
      const message = this.#buffer.subarray(0, line);
      this.#buffer = this.#buffer.subarray(line + 1);
      this.#framed = true;
      this.#receive(message);
    }
    while (this.#buffer.length >= 9) {
      const length = this.#buffer.readUInt32LE(5);
      if (length > maxFrame) throw new Error('Invalid herdr-core frame length.');
      if (this.#buffer.length < 9 + length) break;
      const channel = this.#buffer.readUInt32LE(0);
      const kind = this.#buffer[4];
      const payload = this.#buffer.subarray(9, 9 + length);
      this.#buffer = this.#buffer.subarray(9 + length);
      if (channel === 0 && kind === frame.data) this.#receive(payload);
      else this.onFrame(channel, kind, payload);
    }
  }

  #receive(payload: Buffer): void {
    const message = JSON.parse(payload.toString());
    const pending = this.#pending.get(message.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.#pending.delete(message.id);
    if (message.error) pending.reject(new Error(typeof message.error.message === 'string' ? message.error.message : 'herdr-core request failed.'));
    else pending.resolve(message.result);
  }
}
