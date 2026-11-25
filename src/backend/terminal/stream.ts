import type { TerminalColors, TerminalOutput, TerminalSize } from '../../shared/desktop-api';
import { frame, herdrDisplay, HerdrConnection } from './herdr';

export class TerminalStream {
  #channel?: number;
  #queue: Buffer[] = [];
  #queuedBytes = 0;
  #acknowledge = 0;
  #ended?: string;
  #waiting?: (output: TerminalOutput) => void;

  private constructor(private readonly connection: HerdrConnection) {
    connection.onClose = (error) => this.#finish(error.message);
    connection.onFrame = (channel, kind, bytes) => {
      // On a fresh connection, attach is the only non-RPC channel.
      if (this.#channel !== undefined && channel !== this.#channel) return;
      if (kind === frame.close) {
        let reason = 'Session closed.';
        try { reason = JSON.parse(bytes.toString()).reason || reason; } catch { /* An empty CLOSE acknowledges detachment. */ }
        this.#finish(reason);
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

  static async attach(connection: HerdrConnection, terminal: string, size: TerminalSize, colors: TerminalColors): Promise<TerminalStream> {
    const stream = new TerminalStream(connection);
    const result = await connection.call('terminal.attach', { terminal, ...size, display: herdrDisplay(colors) });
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

  write(text: string): void { this.#send(frame.data, Buffer.from(text)); }

  resize({ cols, rows }: TerminalSize): void {
    const payload = Buffer.alloc(4);
    payload.writeUInt16LE(cols, 0);
    payload.writeUInt16LE(rows, 2);
    this.#send(frame.resize, payload);
  }

  updateColors(colors: TerminalColors): void {
    this.#send(frame.facts, Buffer.from(JSON.stringify(herdrDisplay(colors))));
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
    if (!this.#waiting || (!this.#queuedBytes && !this.#ended)) return;
    const resolve = this.#waiting;
    this.#waiting = undefined;
    if (this.#queuedBytes) {
      const bytes = Uint8Array.from(Buffer.concat(this.#queue, this.#queuedBytes));
      this.#queue = [];
      this.#queuedBytes = 0;
      this.#acknowledge = bytes.length;
      resolve({ bytes });
    } else resolve({ closed: this.#ended! });
  }
}
