import { Socket } from "node:net";

const AUTH = 3;
const COMMAND = 2;
const MAX_COMMAND_BYTES = 1446;
const MAX_PACKET_BYTES = 1 << 20;

export interface CommandRunner {
  run(command: string): Promise<string>;
}

function encode(id: number, type: number, body: string): Buffer {
  const payload = Buffer.from(body, "utf8");
  const packet = Buffer.alloc(14 + payload.length);
  packet.writeInt32LE(10 + payload.length, 0);
  packet.writeInt32LE(id, 4);
  packet.writeInt32LE(type, 8);
  payload.copy(packet, 12);
  return packet;
}

type Pending = { id: number; resolve: (body: string) => void; reject: (error: Error) => void };
type Options = { host: string; port: number; password: string; timeoutMs?: number };

/**
 * Minimal RCON client. Commands run one at a time. The connection opens on first
 * use and reopens after a failure. A command is never retried: after a timeout
 * nobody knows whether the server ran it.
 */
export class Rcon implements CommandRunner {
  readonly #options: Options;
  readonly #timeout: number;
  #socket: Socket | undefined;
  #buffer: Buffer = Buffer.alloc(0);
  #pending: Pending | undefined;
  #nextId = 1;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(options: Options) {
    this.#options = options;
    this.#timeout = options.timeoutMs ?? 5000;
  }

  run(command: string): Promise<string> {
    if (/[\r\n\0]/.test(command)) return Promise.reject(new Error("command contains a line break"));
    if (Buffer.byteLength(command) > MAX_COMMAND_BYTES) return Promise.reject(new Error("command is too long"));
    const result = this.#queue.then(async () => {
      if (!this.#socket) await this.#connect();
      return this.#send(COMMAND, command);
    });
    this.#queue = result.catch(() => {});
    return result;
  }

  close(): void {
    this.#fail(new Error("RCON connection closed"));
  }

  async #connect(): Promise<void> {
    const socket = new Socket();
    this.#socket = socket;
    this.#buffer = Buffer.alloc(0);
    const current = () => this.#socket === socket;
    socket.on("data", (chunk: Buffer) => {
      if (current()) this.#receive(chunk);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("RCON connection timed out")), this.#timeout);
        socket.on("error", (error) => {
          clearTimeout(timer);
          reject(error);
          if (current()) this.#fail(error);
        });
        socket.connect(this.#options.port, this.#options.host, () => {
          clearTimeout(timer);
          resolve();
        });
      });
      socket.on("close", () => {
        if (current()) this.#fail(new Error("RCON connection closed"));
      });
      await this.#send(AUTH, this.#options.password);
    } catch (error) {
      if (current()) this.#fail(error as Error);
      throw error;
    }
  }

  #send(type: number, body: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const id = this.#nextId++;
      const timer = setTimeout(() => this.#fail(new Error("RCON command timed out")), this.#timeout);
      this.#pending = {
        id,
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
      if (this.#socket) this.#socket.write(encode(id, type, body));
      else this.#fail(new Error("RCON connection closed"));
    });
  }

  #receive(chunk: Buffer): void {
    this.#buffer = Buffer.concat([this.#buffer, chunk]);
    while (this.#buffer.length >= 4) {
      const length = this.#buffer.readInt32LE(0);
      if (length < 10 || length > MAX_PACKET_BYTES) return this.#fail(new Error("malformed RCON packet"));
      if (this.#buffer.length < 4 + length) return;
      const id = this.#buffer.readInt32LE(4);
      const body = this.#buffer.toString("utf8", 12, 2 + length);
      this.#buffer = this.#buffer.subarray(4 + length);
      if (id === -1) return this.#fail(new Error("RCON password was rejected"));
      const pending = this.#pending;
      if (pending?.id === id) {
        this.#pending = undefined;
        pending.resolve(body);
      }
    }
  }

  #fail(error: Error): void {
    const socket = this.#socket;
    const pending = this.#pending;
    this.#socket = undefined;
    this.#pending = undefined;
    socket?.destroy();
    pending?.reject(error);
  }
}
