export const MAX_REMINDERS = 10;

/**
 * Lets the character ask to be woken later, since it otherwise only acts when something happens
 * in the game. Held in memory: a gateway restart forgets them, which is the safe direction.
 */
export class Reminders {
  readonly #fire: (text: string) => void;
  readonly #pending = new Set<NodeJS.Timeout>();

  constructor(fire: (text: string) => void) {
    this.#fire = fire;
  }

  /** Returns false when too many are already waiting. */
  add(delayMs: number, text: string): boolean {
    if (this.#pending.size >= MAX_REMINDERS) return false;
    const timer = setTimeout(() => {
      this.#pending.delete(timer);
      this.#fire(text);
    }, delayMs);
    this.#pending.add(timer);
    return true;
  }

  close(): void {
    for (const timer of this.#pending) clearTimeout(timer);
    this.#pending.clear();
  }
}
