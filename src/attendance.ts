export type Absence = "disconnected" | "silent";

type Options = {
  /** Sessions listening for events right now. */
  connected: () => number;
  /** Is any configured player online? Only asked when something looks wrong. */
  anyoneOnline: () => Promise<boolean>;
  onAbsent: (why: Absence) => void;
  onBack: () => void;
  afterMs?: number;
  now?: () => number;
};

/**
 * Notices that nobody is playing the character while a player is on the server: the session is not
 * connected, or a player called the character by name and nothing came back. Without this the
 * children just get no answer and the owner never hears of it.
 */
export class Attendance {
  readonly #options: Required<Options>;
  readonly #name: RegExp;
  #disconnectedSince: number | undefined;
  #calledAt: number | undefined;
  #absent = false;

  constructor(characterName: string, options: Options) {
    this.#name = new RegExp(`(?<![a-z0-9])${characterName}(?![a-z0-9])`, "i");
    this.#options = { afterMs: 120_000, now: Date.now, ...options };
  }

  /** A player wrote in chat. */
  heard(text: string): void {
    if (this.#name.test(text)) this.#calledAt ??= this.#options.now();
  }

  /** The session did something, so somebody is there. */
  acted(): void {
    this.#calledAt = undefined;
  }

  /** Call this every half minute or so. */
  async check(): Promise<void> {
    const { connected, anyoneOnline, onAbsent, onBack, afterMs, now } = this.#options;
    if (connected() > 0) this.#disconnectedSince = undefined;
    else this.#disconnectedSince ??= now();
    const long = (since: number | undefined) => since !== undefined && now() - since >= afterMs;
    const why: Absence | undefined = long(this.#disconnectedSince) ? "disconnected" : long(this.#calledAt) ? "silent" : undefined;
    if (!why) {
      if (this.#absent && this.#calledAt === undefined) {
        this.#absent = false;
        onBack();
      }
      return;
    }
    if (this.#absent) return;
    if (!(await anyoneOnline())) {
      // An empty server needs nobody, and an unanswered call from before does not count later.
      this.#calledAt = undefined;
      return;
    }
    this.#absent = true;
    onAbsent(why);
  }
}
