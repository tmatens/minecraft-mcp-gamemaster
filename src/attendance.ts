/** What a session can say about itself. A fixed list: it never sends words of its own. */
export const PROBLEMS = ["login_missing", "login_expired", "usage_limit"] as const;
export type Problem = (typeof PROBLEMS)[number];
export type Absence = Problem | "disconnected" | "silent";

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
  #problem: Problem | undefined;
  #absent: Absence | undefined;

  constructor(characterName: string, options: Options) {
    this.#name = new RegExp(`(?<![a-z0-9])${characterName}(?![a-z0-9])`, "i");
    this.#options = { afterMs: 120_000, now: Date.now, ...options };
  }

  /** A player wrote in chat. Says whether they called the character by name. */
  heard(text: string): boolean {
    const called = this.#name.test(text);
    if (called) this.#calledAt ??= this.#options.now();
    return called;
  }

  /** The session did something, so somebody is there. */
  acted(): void {
    this.#calledAt = undefined;
    this.#problem = undefined;
  }

  /** A session has just connected. A call that the one before it never answered is not held against it. */
  arrived(): void {
    if (this.#absent) this.#calledAt = undefined;
  }

  /** The session's own word on why it cannot play, or undefined when all is well. */
  report(problem: Problem | undefined): void {
    this.#problem = problem;
  }

  /** Why nobody is playing the character, once that has been noticed. */
  get absent(): Absence | undefined {
    return this.#absent;
  }

  /** Call this every half minute or so. */
  async check(): Promise<void> {
    const { connected, anyoneOnline, onAbsent, onBack, afterMs, now } = this.#options;
    if (connected() > 0) this.#disconnectedSince = undefined;
    else this.#disconnectedSince ??= now();
    const long = (since: number | undefined) => since !== undefined && now() - since >= afterMs;
    const why: Absence | undefined = this.#problem ?? (long(this.#disconnectedSince) ? "disconnected" : long(this.#calledAt) ? "silent" : undefined);
    if (!why) {
      if (this.#absent && this.#calledAt === undefined) {
        this.#absent = undefined;
        onBack();
      }
      return;
    }
    // A known problem is worth saying even after "nobody is there": it tells the owner what to do.
    if (this.#absent && (why === this.#absent || why !== this.#problem)) return;
    if (!(await anyoneOnline())) {
      // An empty server needs nobody, and an unanswered call from before does not count later.
      this.#calledAt = undefined;
      return;
    }
    this.#absent = why;
    onAbsent(why);
  }
}
