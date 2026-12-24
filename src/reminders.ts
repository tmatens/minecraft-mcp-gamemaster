import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import * as z from "zod";

export const MAX_REMINDERS = 10;
/** A reminder this late is about something that is long over. */
const TOO_LATE_MS = 3_600_000;
const RETRY_MS = 2000;

const stored = z.array(z.strictObject({ due: z.int(), text: z.string() })).max(MAX_REMINDERS);
type Reminder = z.infer<typeof stored>[number];

interface Options {
  /** Keeps the reminders over a restart of the gateway. Without it they are only held in memory. */
  path?: string | undefined;
  /** Whether anybody is there to hear it. A reminder that is due waits until this says yes. */
  ready?: () => boolean;
}

/** Lets the character ask to be woken later, since it otherwise only acts when something happens in the game. */
export class Reminders {
  readonly #fire: (text: string) => void;
  readonly #path: string | undefined;
  readonly #ready: () => boolean;
  readonly #timers = new Map<Reminder, NodeJS.Timeout>();

  constructor(fire: (text: string) => void, { path, ready = () => true }: Options = {}) {
    this.#fire = fire;
    this.#path = path;
    this.#ready = ready;
    if (path && existsSync(path)) {
      for (const reminder of stored.parse(JSON.parse(readFileSync(path, "utf8")))) this.#wait(reminder, reminder.due - Date.now());
    }
  }

  /** Returns false when too many are already waiting. */
  add(delayMs: number, text: string): boolean {
    if (this.#timers.size >= MAX_REMINDERS) return false;
    const reminder = { due: Date.now() + delayMs, text };
    this.#save([...this.#timers.keys(), reminder]);
    this.#wait(reminder, delayMs);
    return true;
  }

  /** Stops the clocks. What was still waiting stays in the file for the next start. */
  close(): void {
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
  }

  #wait(reminder: Reminder, delayMs: number): void {
    this.#timers.set(reminder, setTimeout(() => this.#due(reminder), Math.max(0, delayMs)));
  }

  #due(reminder: Reminder): void {
    const late = Date.now() - reminder.due;
    if (late < TOO_LATE_MS && !this.#ready()) return this.#wait(reminder, RETRY_MS);
    this.#timers.delete(reminder);
    try {
      this.#save([...this.#timers.keys()]);
    } catch (error) {
      // It may come a second time after a restart, which is better than not at all.
      console.error("cannot save the reminders:", (error as Error).message);
    }
    if (late >= TOO_LATE_MS) return;
    const minutes = Math.round(late / 60_000);
    this.#fire(minutes > 0 ? `${reminder.text} (${minutes} min late, because the gateway or the session was away)` : reminder.text);
  }

  // Written beside the file and renamed, so a crash cannot leave half a file.
  #save(reminders: Reminder[]): void {
    if (!this.#path) return;
    const temporary = `${this.#path}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(reminders, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, this.#path);
  }
}
