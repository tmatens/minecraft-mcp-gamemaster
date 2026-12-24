import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import * as z from "zod";

export const HELP = ["when_asked", "hints", "step_in"] as const;
export type Help = (typeof HELP)[number];

const stored = z.record(z.string(), z.strictObject({ level: z.int().min(1).max(20), help: z.enum(HELP).optional() }));
type Stored = z.infer<typeof stored>;

/**
 * How hard fights are for each player, and how much help they want. The level follows from how
 * their fights end, so nobody has to judge it, and it is kept in a file.
 */
export class PlayerLevels {
  readonly #starts: Record<string, number>;
  readonly #path: string | undefined;
  #players: Stored;

  constructor(starts: Record<string, number> = {}, path?: string) {
    this.#starts = starts;
    this.#path = path;
    this.#players = path && existsSync(path) ? stored.parse(JSON.parse(readFileSync(path, "utf8"))) : {};
  }

  /** The level, never above the highest one there is. */
  level(player: string, highest: number): number {
    const kept = Object.hasOwn(this.#players, player) ? this.#players[player]!.level : undefined;
    const start = Object.hasOwn(this.#starts, player) ? this.#starts[player]! : 1;
    return Math.min(kept ?? start, highest);
  }

  help(player: string): Help | undefined {
    return Object.hasOwn(this.#players, player) ? this.#players[player]!.help : undefined;
  }

  /** Goes up or down, and returns the level before and after. */
  move(player: string, by: number, highest: number): { from: number; to: number } {
    const from = this.level(player, highest);
    const to = Math.min(Math.max(from + by, 1), highest);
    if (to !== from) this.#save({ ...this.#players, [player]: { ...this.#kept(player), level: to } });
    return { from, to };
  }

  setHelp(player: string, help: Help, highest: number): void {
    this.#save({ ...this.#players, [player]: { level: this.level(player, highest), help } });
  }

  #kept(player: string): { help?: Help } {
    const help = this.help(player);
    return help ? { help } : {};
  }

  #save(players: Stored): void {
    this.#players = players;
    if (!this.#path) return;
    const temporary = `${this.#path}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(players, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, this.#path);
  }
}
