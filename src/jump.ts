import { setTimeout as sleep } from "node:timers/promises";
import { parseDeathLocation } from "./deaths.ts";
import type { CommandRunner } from "./rcon.ts";

/** A hop off a roof is not the jump that everybody is waiting for. */
export const LEAST_FALL = 10;
/** The most that can go unseen between the last look in the air and the landing, in blocks. */
const UNSEEN = 30;
type Times = { idleMs?: number; fallingMs?: number; settleMs?: number };

/**
 * Measures one jump: how far a player falls, and whether they live. It asks the game several times a
 * second where the player is and how far they have fallen, so nobody has to take anybody's word for it.
 */
export class JumpWatch {
  readonly #rcon: CommandRunner;
  readonly #tell: (player: string, text: string) => void;
  readonly #times: Required<Times>;
  #player: string | undefined;
  #reason: string | undefined;
  #closed = false;

  constructor(rcon: CommandRunner, tell: (player: string, text: string) => void, times: Times = {}) {
    this.#rcon = rcon;
    this.#tell = tell;
    this.#times = { idleMs: 250, fallingMs: 30, settleMs: 1500, ...times };
  }

  get player(): string | undefined {
    return this.#player;
  }

  /** What the log says about the player: "died" or "left the game". */
  note(player: string, reason: string): void {
    if (player === this.#player) this.#reason ??= reason;
  }

  close(): void {
    this.#closed = true;
  }

  start(player: string, seconds: number): void {
    this.#player = player;
    this.#reason = undefined;
    this.#follow(player, Date.now() + seconds * 1000)
      .catch(() => "the jump could not be measured: the game did not answer")
      .then((text) => {
        this.#player = undefined;
        if (!this.#closed) this.#tell(player, text);
      })
      .catch((error: Error) => console.error("cannot tell how a jump went:", error.message));
  }

  async #number(player: string, path: string): Promise<number | undefined> {
    const found = /entity data: (-?\d+(?:\.\d+)?(?:E-?\d+)?)[df]?\s*$/.exec(await this.#rcon.run(`data get entity ${player} ${path}`));
    return found ? Number(found[1]) : undefined;
  }

  async #follow(player: string, until: number): Promise<string> {
    let top: number | undefined;
    let fallen = 0;
    while (!this.#closed) {
      const height = await this.#number(player, "Pos[1]");
      const falling = await this.#number(player, "fall_distance");
      if (this.#reason || (falling === 0 && fallen >= LEAST_FALL)) break;
      if (falling !== undefined && falling > 0) {
        fallen = Math.max(fallen, falling);
        // Already in the air when the watch began, so the edge is worked out from how far they have come.
        if (top === undefined && height !== undefined) top = height + falling;
      } else if (falling === 0) {
        // On the ground, in water or gliding: a fall starts from here.
        fallen = 0;
        top = height;
      }
      if (Date.now() >= until && fallen < LEAST_FALL) return `no jump of ${LEAST_FALL} blocks or more was seen before the time was up`;
      // A fall that has begun is seen through, but not for ever.
      if (Date.now() >= until + 60_000) break;
      await sleep(fallen > 1 ? this.#times.fallingMs : this.#times.idleMs);
    }
    if (fallen < LEAST_FALL || top === undefined) return `${player} ${this.#reason ?? "was not seen landing"} before a jump of ${LEAST_FALL} blocks or more was seen`;

    const effect = await this.#rcon.run(`execute if entity @a[name=${player},nbt={active_effects:[{id:"minecraft:resistance"}]}]`);
    const water = await this.#rcon.run(`execute at ${player} if block ~ ~ ~ minecraft:water`);
    let bottom = await this.#number(player, "Pos[1]");
    // The log needs a moment to say that somebody did not survive it.
    await sleep(this.#times.settleMs);
    if (this.#reason === "died") bottom = parseDeathLocation(await this.#rcon.run(`data get entity ${player} LastDeathLocation`))?.y;
    // Somebody who is moved away or comes back to life elsewhere did not fall all that way.
    const measured = bottom === undefined ? fallen : top - bottom;
    const blocks = Math.round(Math.min(Math.max(measured, fallen), fallen + UNSEEN));
    const ending = this.#reason === "died" ? "and died" : this.#reason ? `and ${this.#reason}, so nobody knows how it ended` : "and survived";
    return (
      `the jump is measured: ${player} fell ${blocks} blocks ${ending}` +
      (/^Test passed/.test(water.trim()) ? ", landing in water" : "") +
      (/^Test passed/.test(effect.trim()) ? "; the resistance effect was on, which softens a fall" : "")
    );
  }
}
