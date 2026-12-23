/**
 * Notices when the player of a running event dies or leaves. Without it a lost fight can look like
 * a win: once nobody is near, the game removes the boss, and "is the boss still there?" says no.
 */
export class EventWatch {
  #player: string | undefined;
  #reason: string | undefined;

  start(player: string): void {
    this.#player = player;
    this.#reason = undefined;
  }

  note(player: string, reason: string): void {
    if (player === this.#player) this.#reason ??= reason;
  }

  /** Why the running event should stop, or undefined. */
  get reason(): string | undefined {
    return this.#reason;
  }

  /** Whose event is running, if any. Only one runs at a time, and no old cleanup runs beside it. */
  get player(): string | undefined {
    return this.#player;
  }

  /** Ends the running event early, for example when the gateway shuts down. */
  interrupt(reason: string): void {
    if (this.#player) this.#reason ??= reason;
  }

  stop(): void {
    this.#player = undefined;
    this.#reason = undefined;
  }
}
