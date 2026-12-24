import { randomInt } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import * as z from "zod";

type Runner = { run(command: string): Promise<string> };
type Spot = { x: number; y: number; z: number };

const stored = z.strictObject({
  x: z.int(),
  y: z.int(),
  z: z.int(),
  /** How many items went in. Fewer than that means somebody has found it. */
  count: z.int(),
  forced: z.boolean(),
  /** When the hunt ends, and once it is found, when the barrel is given up. */
  until: z.int(),
  player: z.string(),
  found: z.boolean(),
});
type Hunt = z.infer<typeof stored>;

/** How far away the treasure may be, in blocks. Close enough that the game has the land loaded. */
export const DISTANCES = { near: [12, 25], medium: [30, 55], far: [60, 100] } as const;
export type Distance = keyof typeof DISTANCES;

const WORLD = "execute in minecraft:overworld";
const TRIES = 24;
/** After the find the barrel stays this long, so nobody loses what they had no time to take. */
const EMPTYING_MS = 5 * 60_000;
const LANDS = ["is_forest", "is_taiga", "is_jungle", "is_savanna", "is_badlands", "is_beach", "is_river", "is_mountain", "is_hill"];
const PLACES = ["plains", "desert", "swamp", "mangrove_swamp", "snowy_plains", "cherry_grove", "meadow", "sunflower_plains"];
const GROUNDS = ["grass_block", "sand", "red_sand", "stone", "snow_block", "gravel", "podzol", "dirt", "terracotta", "ice", "mud"];

const passed = (text: string) => /^Test passed/.test(text.trim());
const failed = (text: string) => /^Test failed/.test(text.trim());

/** Eight directions, from the way the game counts: x grows to the east and z to the south. */
export function direction(dx: number, dz: number): string {
  const names = ["east", "south-east", "south", "south-west", "west", "north-west", "north", "north-east"];
  return names[(Math.round(Math.atan2(dz, dx) / (Math.PI / 4)) + 8) % 8]!;
}

/**
 * One barrel with a prize, hidden on the ground somewhere near a player. It only ever goes into
 * empty air, and it is taken away again when the hunt is over. The character learns no coordinates,
 * only what a clue needs. The hunt is kept in a file, so a restart does not leave a barrel behind.
 */
export class TreasureHunt {
  readonly #rcon: Runner;
  readonly #path: string | undefined;
  readonly #tell: (player: string, text: string) => void;
  readonly #players: readonly string[];
  #hunt: Hunt | undefined;
  #starting = false;
  #timer: NodeJS.Timeout | undefined;
  #looking = false;

  constructor(rcon: Runner, players: readonly string[], tell: (player: string, text: string) => void, path?: string) {
    this.#rcon = rcon;
    this.#players = players;
    this.#tell = tell;
    this.#path = path;
    if (path && existsSync(path)) this.#hunt = stored.nullable().parse(JSON.parse(readFileSync(path, "utf8"))) ?? undefined;
  }

  /** Looks at the barrel every two seconds. */
  watch(everyMs = 2000): void {
    this.#timer = setInterval(() => {
      if (this.#looking || !this.#hunt) return;
      this.#looking = true;
      this.look()
        .catch(() => {}) // The game did not answer. The next look asks again.
        .finally(() => (this.#looking = false));
    }, everyMs);
    this.#timer.unref();
  }

  close(): void {
    clearInterval(this.#timer);
  }

  get running(): boolean {
    return this.#starting || (this.#hunt !== undefined && !this.#hunt.found);
  }

  /** Hides the prize. Returns false when no good spot was found near the player. */
  async hide(player: string, from: Spot, distance: Distance, prize: { item: string; count: number }[], minutes: number, now = Date.now()): Promise<boolean> {
    this.#starting = true;
    try {
      // What was found before is cleared up first: there is one barrel at a time.
      if (this.#hunt) await this.#remove(this.#hunt);
      for (let tries = 0; tries < TRIES; tries++) {
        const [least, most] = DISTANCES[distance];
        const angle = (randomInt(3600) / 1800) * Math.PI;
        const far = randomInt(least, most + 1);
        const spot = await this.#ground(Math.floor(from.x + Math.cos(angle) * far), Math.floor(from.z + Math.sin(angle) * far));
        if (!spot) continue;
        const at = `${spot.x} ${spot.y} ${spot.z}`;
        const items = prize.map(({ item, count }, slot) => `{Slot:${slot}b,id:"${item}",count:${count}}`).join(",");
        // Written down first, so a crash right after still leads to a clean world.
        const forced = /^Marked/.test(await this.#rcon.run(`${WORLD} run forceload add ${spot.x} ${spot.z}`));
        const count = prize.reduce((total, one) => total + one.count, 0);
        this.#save({ ...spot, count, forced, until: now + minutes * 60_000, player, found: false });
        await this.#rcon.run(`${WORLD} run setblock ${at} minecraft:barrel[facing=up]{CustomName:"Treasure",Items:[${items}]} keep`);
        if ((await this.#left(spot)) === count) return true;
        await this.#remove(this.#hunt!);
      }
      return false;
    } finally {
      this.#starting = false;
    }
  }

  /** The highest ground at a place, if a barrel can stand there: in empty air, not on water, lava or a tree top. */
  async #ground(x: number, depth: number): Promise<Spot | undefined> {
    if (!passed(await this.#rcon.run(`${WORLD} if loaded ${x} 64 ${depth}`))) return undefined;
    const column = `${WORLD} positioned ${x} 0 ${depth} positioned over motion_blocking_no_leaves`;
    await this.#rcon.run("kill @e[type=minecraft:marker,tag=gm_treasure]");
    await this.#rcon.run(`${column} run summon minecraft:marker ~ ~ ~ {Tags:["gm_treasure"]}`);
    const position = await this.#rcon.run("data get entity @e[type=minecraft:marker,tag=gm_treasure,limit=1] Pos[1]");
    await this.#rcon.run("kill @e[type=minecraft:marker,tag=gm_treasure]");
    const height = /entity data: (-?\d+(?:\.\d+)?)d?\s*$/.exec(position)?.[1];
    if (height === undefined) return undefined;
    const y = Math.floor(Number(height));
    const floor = `${x} ${y - 1} ${depth}`;
    const good = await this.#rcon.run(
      `${WORLD} if block ${x} ${y} ${depth} #minecraft:air if block ${x} ${y + 1} ${depth} #minecraft:air unless block ${floor} #minecraft:air` +
        ` unless block ${floor} minecraft:water unless block ${floor} minecraft:lava unless block ${floor} #minecraft:leaves`,
    );
    return passed(good) ? { x, y, z: depth } : undefined;
  }

  /** How many items are in the barrel: 0 also when it is gone, undefined when the game gave no clear answer. */
  async #left({ x, y, z: depth }: Spot): Promise<number | undefined> {
    const barrel = await this.#rcon.run(`${WORLD} if block ${x} ${y} ${depth} minecraft:barrel`);
    if (failed(barrel)) return 0;
    if (!passed(barrel)) return undefined;
    const items = await this.#rcon.run(`${WORLD} if items block ${x} ${y} ${depth} container.* *`);
    if (failed(items)) return 0;
    return passed(items) ? Number(/count: (\d+)/i.exec(items)?.[1] ?? 1) : undefined;
  }

  /** One look: has somebody found it, is the time up, may the barrel go? */
  async look(now = Date.now()): Promise<void> {
    const hunt = this.#hunt;
    if (!hunt || this.#starting) return;
    const left = await this.#left(hunt);
    if (left === undefined || this.#hunt !== hunt) return;
    if (hunt.found) {
      if (left === 0) await this.#remove(hunt);
      // Whatever is still in it by then belongs to a player, so it is left where it is.
      else if (now >= hunt.until) await this.#release(hunt);
      return;
    }
    const at = `${WORLD} positioned ${hunt.x} ${hunt.y} ${hunt.z}`;
    if (left < hunt.count) {
      const near: string[] = [];
      for (const player of this.#players) {
        if (passed(await this.#rcon.run(`${at} if entity @a[name=${player},distance=..8]`))) near.push(player);
      }
      this.#save({ ...hunt, found: true, until: now + EMPTYING_MS });
      this.#tell(near[0] ?? hunt.player, `the treasure was found; ${near.length > 0 ? `next to it: ${near.join(", ")}` : "nobody on the player list was next to it"}`);
      return;
    }
    if (now >= hunt.until) {
      await this.#remove(hunt);
      this.#tell(hunt.player, "the treasure hunt is over: the time ran out and nobody found it; the treasure is gone");
      return;
    }
    // A little sparkle for who comes close.
    await this.#rcon.run(`${at} if entity @a[distance=..14] run particle minecraft:happy_villager ~0.5 ~1.2 ~0.5 0.3 0.3 0.3 0 6`);
  }

  /** What the character may know to make up a clue, seen from a player. */
  async clue(from: Spot): Promise<string> {
    const hunt = this.#hunt;
    if (!hunt || hunt.found) return "no treasure is hidden right now";
    const [dx, dz, up] = [hunt.x + 0.5 - from.x, hunt.z + 0.5 - from.z, hunt.y - from.y];
    const far = Math.hypot(dx, dz);
    const { x, y, z: depth } = hunt;
    const first = async (names: string[], question: (name: string) => string) => {
      for (const name of names) if (passed(await this.#rcon.run(`${WORLD} if ${question(name)}`))) return name.replace(/^is_/, "").replaceAll("_", " ");
      return undefined;
    };
    const land =
      (await first(PLACES, (name) => `biome ${x} ${y} ${depth} minecraft:${name}`)) ??
      (await first(LANDS, (name) => `biome ${x} ${y} ${depth} #minecraft:${name}`));
    const ground = await first(GROUNDS, (name) => `block ${x} ${y - 1} ${depth} minecraft:${name}`);
    const parts = [
      far < 5 ? "right next to them" : `about ${Math.max(5, Math.round(far / 5) * 5)} blocks to the ${direction(dx, dz)}`,
      Math.abs(up) < 3 ? "at about the same height" : `about ${Math.round(Math.abs(up))} blocks ${up > 0 ? "higher" : "lower"}`,
      ...(land ? [`land: ${land}`] : []),
      ...(ground ? [`it stands on: ${ground}`] : []),
      `${Math.max(1, Math.round((hunt.until - Date.now()) / 60_000))} minutes left`,
    ];
    return `the treasure is ${parts.join("; ")}`;
  }

  /** Ends the hunt early. Returns false when none was running. */
  async stop(): Promise<boolean> {
    const hunt = this.#hunt;
    if (!hunt || hunt.found) return false;
    await this.#remove(hunt);
    return true;
  }

  /** Takes the barrel away, unless a player has put something of their own in it. */
  async #remove(hunt: Hunt): Promise<void> {
    const left = await this.#left(hunt);
    if (left === undefined) throw new Error("the game did not answer");
    const at = `${hunt.x} ${hunt.y} ${hunt.z}`;
    if (left === 0 || (!hunt.found && left === hunt.count)) {
      await this.#rcon.run(`${WORLD} if block ${at} minecraft:barrel run setblock ${at} minecraft:air`);
    }
    await this.#release(hunt);
  }

  async #release(hunt: Hunt): Promise<void> {
    if (hunt.forced) await this.#rcon.run(`${WORLD} run forceload remove ${hunt.x} ${hunt.z}`);
    this.#save(undefined);
  }

  #save(hunt: Hunt | undefined): void {
    this.#hunt = hunt;
    if (!this.#path) return;
    const temporary = `${this.#path}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(hunt ?? null, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, this.#path);
  }
}
