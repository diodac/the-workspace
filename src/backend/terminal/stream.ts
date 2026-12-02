import type { TerminalColors, TerminalOutput, TerminalSize } from '../../shared/desktop-api';
import { frame, herdrDisplay, HerdrConnection } from './herdr';

export class TerminalStream {
  #channel?: number;
  #queue: (Buffer | TerminalSize)[] = [];
  #initialSize?: TerminalSize;
  #queuedBytes = 0;
  #acknowledge = 0;
  #ended?: string;
  #waiting?: (output: TerminalOutput) => void;

  private constructor(private readonly connection: HerdrConnection, private readonly observe: boolean) {
    connection.onClose = (error) => this.#finish(error.message);
    connection.onFrame = (channel, kind, bytes) => {
      // On a fresh connection, attach is the only non-RPC channel.
      if (this.#channel !== undefined && channel !== this.#channel) return;
      if (kind === frame.close) {
        let reason = 'Session closed.';
        try { reason = JSON.parse(bytes.toString()).reason || reason; } catch { /* An empty CLOSE acknowledges detachment. */ }
        this.#finish(reason);
      } else if (kind === frame.resize && observe && !this.#ended) {
        if (bytes.length !== 4) { connection.close(new Error('Invalid observed terminal size frame.')); return; }
        const size = observerSize(bytes.readUInt16LE(0), bytes.readUInt16LE(2));
        if (!size) { connection.close(new Error('Unsupported observed terminal size.')); return; }
        if (this.#queue.length && !Buffer.isBuffer(this.#queue.at(-1))) this.#queue.pop();
        this.#queue.push(size);
        this.#flush();
      } else if (kind === frame.data && bytes.length && !this.#ended) {
        this.#queuedBytes += bytes.length;
        if (this.#queuedBytes > 512 * 1024) {
          connection.close(new Error('herdr-core exceeded the terminal output window.'));
          return;
        }
        this.#queue.push(bytes);
        this.#flush();
      }
    };
  }

  static async attach(connection: HerdrConnection, terminal: string, size: TerminalSize, colors: TerminalColors, observe = false): Promise<TerminalStream> {
    if (observe) {
      // An older core could ignore unknown parameters and attach as a regular viewer.
      const schema = await connection.call('rpc.discover', {});
      const method = Array.isArray(schema.methods) && schema.methods.find(method => method?.name === 'terminal.attach');
      if (!Array.isArray(method?.params) || !method.params.some((param: { name?: unknown }) => param?.name === 'observe')) {
        throw new Error('This Herdr Core does not support read-only terminal previews.');
      }
    }
    const stream = new TerminalStream(connection, observe);
    const result = await connection.call('terminal.attach', observe
      ? { terminal, ...size, observe: true, resize_notifications: true, history: 500 }
      : { terminal, ...size, display: herdrDisplay(colors) });
    if (observe) {
      const remote = result.terminal as { cols?: unknown; rows?: unknown } | undefined;
      if (!result.resize_notifications || !(stream.#initialSize = observerSize(remote?.cols, remote?.rows))) {
        throw new Error('Could not get the observed terminal size from Herdr Core.');
      }
    }
    if (typeof result.channel !== 'number' || !Number.isInteger(result.channel) || result.channel < 1 || result.channel > 0xffffffff) {
      throw new Error('Invalid terminal channel from herdr-core.');
    }
    stream.#channel = result.channel;
    return stream;
  }

  next(): Promise<TerminalOutput> {
    if (this.#waiting) throw new Error('A terminal read is already pending.');
    if (this.#acknowledge) {
      const credit = Buffer.alloc(4);
      credit.writeUInt32LE(this.#acknowledge);
      this.#acknowledge = 0;
      this.#send(frame.credit, credit);
    }
    return new Promise((resolve) => {
      this.#waiting = resolve;
      this.#flush();
    });
  }

  write(text: string): void {
    if (!this.observe) this.#send(frame.data, Buffer.from(text));
  }

  resize({ cols, rows }: TerminalSize): void {
    if (this.observe) return;
    const payload = Buffer.alloc(4);
    payload.writeUInt16LE(cols, 0);
    payload.writeUInt16LE(rows, 2);
    this.#send(frame.resize, payload);
  }

  updateColors(colors: TerminalColors): void {
    if (!this.observe) this.#send(frame.facts, Buffer.from(JSON.stringify(herdrDisplay(colors))));
  }

  close(): void {
    this.#send(frame.close);
    this.connection.close();
  }

  #send(kind: number, bytes?: Buffer): void {
    if (this.#channel !== undefined && !this.#ended) this.connection.send(this.#channel, kind, bytes);
  }

  #finish(reason: string): void {
    this.#ended ??= reason;
    this.#flush();
  }

  #flush(): void {
    if (!this.#waiting || (!this.#initialSize && !this.#queue.length && !this.#ended)) return;
    const resolve = this.#waiting;
    this.#waiting = undefined;
    if (this.#initialSize) {
      const size = this.#initialSize;
      this.#initialSize = undefined;
      resolve({ size });
    } else if (this.#queue.length) {
      const next = this.#queue[0];
      if (!Buffer.isBuffer(next)) {
        this.#queue.shift();
        resolve({ size: next });
        return;
      }
      const boundary = this.observe ? this.#queue.findIndex(part => !Buffer.isBuffer(part)) : -1;
      const buffers = this.#queue.splice(0, boundary === -1 ? this.#queue.length : boundary) as Buffer[];
      const bytes = Uint8Array.from(Buffer.concat(buffers));
      this.#queuedBytes -= bytes.length;
      this.#acknowledge = bytes.length;
      resolve({ bytes });
    } else resolve({ closed: this.#ended! });
  }
}

function observerSize(cols: unknown, rows: unknown): TerminalSize | undefined {
  const valid = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 1000;
  if (valid(cols) && valid(rows)) return { cols, rows };
}
