/** What the watch is told when the log reports a death. */
export const DIED = "died";

/**
 * Notices when a player of a running event dies or leaves. Without it a lost fight can look like
 * a win: once nobody is near, the game removes the boss, and "is the boss still there?" says no.
 * In a team event the others go on, and the event stops when the last of them is out.
 */
export class EventWatch {
  #playing: string[] = [];
  #out = new Map<string, string>();
  #player: string | undefined;
  #reason: string | undefined;

  start(...players: [string, ...string[]]): void {
    this.stop();
    this.#player = players[0];
    this.#playing = [...players];
  }

  note(player: string, reason: string): void {
    if (!this.#playing.includes(player)) return;
    this.#playing = this.#playing.filter((name) => name !== player);
    this.#out.set(player, reason);
    if (this.#playing.length > 0) return;
    const all = [...this.#out].map(([name, why]) => `${name} ${why}`);
    this.#reason ??= all.join(" and ");
  }

  /** Why the running event should stop, or undefined. */
  get reason(): string | undefined {
    return this.#reason;
  }

  /** Whose event is running, if any. Only one runs at a time, and no old cleanup runs beside it. */
  get player(): string | undefined {
    return this.#player;
  }

  /** Who is still in the running event. */
  get playing(): readonly string[] {
    return this.#playing;
  }

  /** Who fell or left on the way, and why. */
  get out(): ReadonlyMap<string, string> {
    return this.#out;
  }

  /** Ends the running event early, for example when the gateway shuts down. */
  interrupt(reason: string): void {
    if (this.#player) this.#reason ??= `${this.#player} ${reason}`;
  }

  stop(): void {
    this.#playing = [];
    this.#out = new Map();
    this.#player = undefined;
    this.#reason = undefined;
  }
}
