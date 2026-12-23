import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import * as z from "zod";

const KEEP = 5;
const death = z.strictObject({
  time: z.string(),
  dimension: z.string().regex(/^[a-z0-9_.-]+:[a-z0-9_./-]+$/),
  x: z.int(),
  y: z.int(),
  z: z.int(),
});
const stored = z.record(z.string(), z.array(death).max(KEEP));
export type Death = z.infer<typeof death>;

/** Reads the game's own answer to "where did this player last die". Nothing else is trusted as a position. */
export function parseDeathLocation(output: string): Omit<Death, "time"> | undefined {
  const dimension = /dimension: "([a-z0-9_.-]+:[a-z0-9_./-]+)"/.exec(output)?.[1];
  const position = /pos: \[I; (-?\d+), (-?\d+), (-?\d+)\]/.exec(output);
  if (!dimension || !position) return undefined;
  const [x, y, depth] = position.slice(1).map(Number) as [number, number, number];
  return { dimension, x, y, z: depth };
}

/**
 * The last few places each player died, newest first. The game itself only
 * remembers the latest one, which is no help for things left at an older spot.
 */
export class DeathLog {
  readonly #path: string | undefined;
  #deaths: Record<string, Death[]>;

  constructor(path?: string) {
    this.#path = path;
    this.#deaths = path && existsSync(path) ? stored.parse(JSON.parse(readFileSync(path, "utf8"))) : {};
  }

  list(player: string): readonly Death[] {
    // A player may be called "constructor"; only what was stored counts.
    return Object.hasOwn(this.#deaths, player) ? this.#deaths[player]! : [];
  }

  add(player: string, where: Omit<Death, "time">): void {
    const entry = { time: new Date().toISOString(), ...where };
    this.#deaths = { ...this.#deaths, [player]: [entry, ...this.list(player)].slice(0, KEEP) };
    if (!this.#path) return;
    const temporary = `${this.#path}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(this.#deaths, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, this.#path);
  }
}
