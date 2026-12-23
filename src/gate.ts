import { RateLimiter } from "./actions.ts";
import type { Config } from "./config.ts";
import type { ParsedEvent } from "./events.ts";

const MINUTE = 60_000;

/**
 * Decides which events reach the session. Every event passed on costs a model turn, and on a
 * server without account checks anybody can type under a listed name, so the flow is capped here.
 */
export class EventGate {
  readonly #limits: Config["limits"];
  readonly #limiter: RateLimiter;

  constructor(limits: Config["limits"], limiter = new RateLimiter()) {
    this.#limits = limits;
    this.#limiter = limiter;
  }

  allows(event: ParsedEvent): boolean {
    // How an event ended is the gateway's own word, and the character is waiting for it.
    if (event.type === "result") return true;
    // The character's own reminders are few, and a busy chat must not swallow them.
    if (event.type === "reminder") return this.#limiter.take("reminder", 10, MINUTE);
    // Anyone can join and leave over and over; two notices a minute is plenty.
    if (event.type === "stranger") return this.#limiter.take("stranger", 2, MINUTE);
    if (!this.#limiter.take(`player:${event.player}`, this.#limits.heard_per_player_per_minute, MINUTE)) return false;
    return this.#limiter.take("all", this.#limits.heard_per_minute, MINUTE);
  }
}
