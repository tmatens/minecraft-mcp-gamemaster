import { type Spot } from "./ground.ts";
import type { CommandRunner } from "./rcon.ts";

/** How far the character can see around a player: sideways, down and up from the feet. */
export const REACH = 5;
const DOWN = 3;
const UP = 4;
/** One command tests as many places as fit in it. RCON takes 1446 bytes. */
const MAX_LENGTH = 1400;
/** Longest wall-to-wall distance of a room from where the player stands, and the most places in a room. */
const FAR = 16;
const ROOM = 600;

/** The game has no tag for chests, but piglins guard them all. The gold in this tag holds no items. */
const CHESTS = "#minecraft:guarded_by_piglins";
/** What may be inside a room without being its wall. */
const NOT_A_WALL = [
  "air", "cave_air", "torch", "wall_torch", "soul_torch", "soul_wall_torch", "copper_torch", "copper_wall_torch", "redstone_torch", "redstone_wall_torch",
  "lantern", "soul_lantern", "spawner", "ladder", "fire", "light",
].map((name) => `"minecraft:${name}"`);

export type Place = { dimension: string; feet: Spot };
export class LookError extends Error {}

const near = (n: number) => (n === 0 ? "~" : `~${n}`);
const at = ({ x, y, z }: Spot) => `${near(x)} ${near(y)} ${near(z)}`;
const predicate = ({ x, y, z }: Spot, what: string) => `{type:"minecraft:location_check",offsetX:${x},offsetY:${y},offsetZ:${z},predicate:{${what}}}`;
const from = ({ dimension, feet }: Place) => `execute in ${dimension} positioned ${feet.x} ${feet.y} ${feet.z}`;

async function yes(rcon: CommandRunner, text: string): Promise<boolean> {
  const answer = (await rcon.run(text)).trim();
  if (/^Test passed/.test(answer)) return true;
  // The game says nothing at all when an earlier part of a long question gets the no.
  if (answer === "" || /^Test failed/.test(answer)) return false;
  throw new LookError(`the game could not look: ${answer.slice(0, 120)}`);
}

/**
 * The places where a condition holds. "unless A unless B ..." passes only when none of them holds,
 * so one command clears many places, and only a group with a hit is split.
 */
async function where(rcon: CommandRunner, place: Place, spots: Spot[], condition: (spot: Spot) => string): Promise<Spot[]> {
  const start = from(place);
  const search = async (group: Spot[], known = false): Promise<Spot[]> => {
    if (!known && (await yes(rcon, start + group.map((spot) => ` unless ${condition(spot)}`).join("")))) return [];
    if (group.length === 1) return group;
    const half = Math.ceil(group.length / 2);
    const first = await search(group.slice(0, half));
    // The group has a hit. If it is not in the first half, it is in the second.
    return [...first, ...(await search(group.slice(half), first.length === 0))];
  };
  const found: Spot[] = [];
  let group: Spot[] = [];
  let length = start.length;
  for (const spot of spots) {
    const more = Buffer.byteLength(condition(spot)) + 8;
    if (group.length > 0 && length + more > MAX_LENGTH) {
      found.push(...(await search(group)));
      group = [];
      length = start.length;
    }
    group.push(spot);
    length += more;
  }
  if (group.length > 0) found.push(...(await search(group)));
  return found;
}

function box(low: Spot, high: Spot): Spot[] {
  const spots: Spot[] = [];
  for (let y = low.y; y <= high.y; y++) for (let x = low.x; x <= high.x; x++) for (let z = low.z; z <= high.z; z++) spots.push({ x, y, z });
  return spots;
}
const around = () => box({ x: -REACH, y: -DOWN, z: -REACH }, { x: REACH, y: UP, z: REACH });
const distance = ({ x, y, z }: Spot) => Math.hypot(x, y, z);
const world = ({ feet }: Place, spots: Spot[], most: number) =>
  [...spots].sort((a, b) => distance(a) - distance(b)).slice(0, most).map(({ x, y, z }) => [feet.x + x, feet.y + y, feet.z + z]);

/** Where a block, or one of a group such as #minecraft:planks, is around a player. */
export async function findBlocks(rcon: CommandRunner, place: Place, block: string): Promise<{ count: number; nearest: number[][] }> {
  const found = await where(rcon, place, around(), (spot) => `block ${at(spot)} ${block}`);
  return { count: found.length, nearest: world(place, found, 5) };
}

/** Adds up items in the chests, barrels and shulker boxes around a player. It does not look into a box inside a chest. */
export async function countInChests(rcon: CommandRunner, place: Place, items: string[]): Promise<{ chests: number; counts: Record<string, number> }> {
  const chests = await where(rcon, place, around(), (spot) => `block ${at(spot)} ${CHESTS}`);
  const counts: Record<string, number> = {};
  for (const item of items) {
    counts[item] = 0;
    for (const spot of chests) {
      const answer = await rcon.run(`${from(place)} if items block ${at(spot)} container.* ${item}`);
      counts[item] += Number(/^Test passed\. Count: (\d+)/.exec(answer.trim())?.[1] ?? 0);
    }
  }
  return { chests: chests.length, counts };
}

/** Measures the room a player stands in, from wall to wall through where they stand, and looks for dark places in it. */
export async function checkRoom(rcon: CommandRunner, place: Place, light: number) {
  const open = (spot: Spot) => yes(rcon, `${from(place)} if predicate ${predicate(spot, `block:{blocks:[${NOT_A_WALL.join(",")}]}`)}`);
  if (!(await open({ x: 0, y: 0, z: 0 }))) throw new LookError("the player is not standing in an open space");
  const reach = async (step: Spot): Promise<number> => {
    for (let n = 1; n <= FAR; n++) if (!(await open({ x: step.x * n, y: step.y * n, z: step.z * n }))) return n - 1;
    throw new LookError(`there is no wall, floor or ceiling within ${FAR} blocks on every side`);
  };
  const low = { x: -(await reach({ x: -1, y: 0, z: 0 })), y: -(await reach({ x: 0, y: -1, z: 0 })), z: -(await reach({ x: 0, y: 0, z: -1 })) };
  const high = { x: await reach({ x: 1, y: 0, z: 0 }), y: await reach({ x: 0, y: 1, z: 0 }), z: await reach({ x: 0, y: 0, z: 1 }) };
  const size = { east_west: high.x - low.x + 1, north_south: high.z - low.z + 1, height: high.y - low.y + 1 };
  const spots = box(low, high);
  if (spots.length > ROOM) throw new LookError(`the room is too big to check: ${size.east_west} by ${size.north_south} and ${size.height} high`);
  const blank = await where(rcon, place, spots, (spot) => `block ${at(spot)} #minecraft:air`);
  const dark = await where(rcon, place, blank, (spot) => `predicate ${predicate(spot, `light:{light:{max:${light - 1}}}`)}`);
  return {
    ...size,
    corners: [low, high].map(({ x, y, z }) => [place.feet.x + x, place.feet.y + y, place.feet.z + z]),
    places_with_a_block: spots.length - blank.length,
    [`air_darker_than_${light}`]: dark.length,
    nearest_dark: world(place, dark, 5),
  };
}
