import type { CommandRunner } from "./rcon.ts";

export type Spot = { x: number; y: number; z: number };

const WORLD = "execute in minecraft:overworld";

export const passed = (text: string) => /^Test passed/.test(text.trim());

/** Nothing to stand on: water and what grows in it, what hurts, and tree tops. */
const NO_FLOOR = ["water", "seagrass", "tall_seagrass", "kelp", "kelp_plant", "bubble_column", "lava", "cactus", "magma_block", "powder_snow", "#leaves"];

/**
 * The highest ground at a place in the overworld where a player can stand: not on water, lava or a
 * tree top. Undefined also where the land is not loaded. Grass, flowers and snow may cover it,
 * unless "empty" asks for a place to put a block.
 */
export async function groundAt(rcon: CommandRunner, x: number, depth: number, empty = false): Promise<Spot | undefined> {
  if (!passed(await rcon.run(`${WORLD} if loaded ${x} 64 ${depth}`))) return undefined;
  const column = `${WORLD} positioned ${x} 0 ${depth} positioned over motion_blocking_no_leaves`;
  await rcon.run("kill @e[type=minecraft:marker,tag=gm_ground]");
  await rcon.run(`${column} run summon minecraft:marker ~ ~ ~ {Tags:["gm_ground"]}`);
  const position = await rcon.run("data get entity @e[type=minecraft:marker,tag=gm_ground,limit=1] Pos[1]");
  await rcon.run("kill @e[type=minecraft:marker,tag=gm_ground]");
  const height = /entity data: (-?\d+(?:\.\d+)?)d?\s*$/.exec(position)?.[1];
  if (height === undefined) return undefined;
  const y = Math.floor(Number(height));
  const floor = `${x} ${y - 1} ${depth}`;
  // The height is that of the highest block that stops a player, so there is room above it in any case.
  const free = empty ? ` if block ${x} ${y} ${depth} #minecraft:air if block ${x} ${y + 1} ${depth} #minecraft:air` : "";
  const firm = NO_FLOOR.map((name) => ` unless block ${floor} ${name.replace(/^#?/, "$&minecraft:")}`).join("");
  const good = await rcon.run(`${WORLD}${free} unless block ${floor} #minecraft:air${firm}`);
  return passed(good) ? { x, y, z: depth } : undefined;
}
