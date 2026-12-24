import { randomInt } from "node:crypto";
import type { Spot } from "./ground.ts";

/** Courses the gateway makes up: about how long they are in blocks, and how many checkpoints they have. */
export const LENGTHS = { short: { blocks: 100, checkpoints: 3 }, medium: { blocks: 200, checkpoints: 5 }, long: { blocks: 300, checkpoints: 7 } } as const;
export type Length = keyof typeof LENGTHS;

/** The land is looked at in squares of this size, and may go up or down this much from one to the next, in blocks. */
const STEP = 10;
const STEEPEST = 5;
/** The most squares to look at for one course, so it does not keep the server busy. */
const MOST_SQUARES = 320;

type Square = { spot: Spot; next: { to: Square; blocks: number }[] };

/** The squares that can be reached on foot from the start, nearest first. */
async function explore(start: Spot, reach: number, groundAt: (x: number, z: number) => Promise<Spot | undefined>): Promise<Square[]> {
  const key = (x: number, z: number) => `${x} ${z}`;
  const known = new Map<string, Square | undefined>([[key(0, 0), { spot: start, next: [] }]]);
  const found = [{ x: 0, z: 0, square: known.get(key(0, 0))! }];
  for (let index = 0; index < found.length; index++) {
    const { x, z, square } = found[index]!;
    for (const [dx, dz] of [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [-1, -1], [1, -1]] as const) {
      const [toX, toZ] = [x + dx, z + dz];
      const at = key(toX, toZ);
      if (!known.has(at)) {
        if (known.size >= MOST_SQUARES || Math.hypot(toX, toZ) * STEP > reach) continue;
        const spot = await groundAt(start.x + toX * STEP, start.z + toZ * STEP);
        known.set(at, spot && { spot, next: [] });
      }
      const to = known.get(at);
      if (!to || Math.abs(to.spot.y - square.spot.y) > STEEPEST) continue;
      square.next.push({ to, blocks: Math.hypot(dx, dz) * STEP });
      if (!found.some((one) => one.square === to)) found.push({ x: toX, z: toZ, square: to });
    }
  }
  return found.map((one) => one.square);
}

/** How far it is on foot from one square to all others, and the way back from each. */
function distances(from: Square): Map<Square, { blocks: number; back?: Square }> {
  const far = new Map<Square, { blocks: number; back?: Square }>([[from, { blocks: 0 }]]);
  const open = new Set([from]);
  while (open.size > 0) {
    const [here] = [...open].sort((a, b) => far.get(a)!.blocks - far.get(b)!.blocks) as [Square];
    open.delete(here);
    for (const { to, blocks } of here.next) {
      const total = far.get(here)!.blocks + blocks;
      if (total >= (far.get(to)?.blocks ?? Infinity)) continue;
      far.set(to, { blocks: total, back: here });
      open.add(to);
    }
  }
  return far;
}

/**
 * Checkpoints for a course that begins and ends at the start: a loop that goes round what is in the
 * way, or out and back where no loop fits. Undefined when there is not enough land to walk on.
 */
export async function layOut(
  start: Spot,
  length: Length,
  groundAt: (x: number, z: number) => Promise<Spot | undefined>,
): Promise<{ checkpoints: Spot[]; blocks: number } | undefined> {
  const { blocks: wanted, checkpoints } = LENGTHS[length];
  const round = wanted / (2 * Math.PI);
  const squares = await explore(start, 2 * round + STEP, groundAt);
  const home = squares[0]!;
  const cache = new Map<Square, ReturnType<typeof distances>>();
  const from = (square: Square) => {
    if (!cache.has(square)) cache.set(square, distances(square));
    return cache.get(square)!;
  };

  const loops: { points: Square[]; blocks: number }[] = [];
  for (let turn = 0; turn < 24; turn++) {
    const angle = (turn / 12) * Math.PI;
    const centre = { x: start.x - Math.cos(angle) * round, z: start.z - Math.sin(angle) * round };
    const points = Array.from({ length: checkpoints }, (_, index) => {
      const at = angle + (2 * Math.PI * (index + 1)) / (checkpoints + 1);
      const off = ({ spot }: Square) => Math.hypot(spot.x - centre.x - Math.cos(at) * round, spot.z - centre.z - Math.sin(at) * round);
      const nearest = squares.reduce((best, square) => (off(square) < off(best) ? square : best));
      return off(nearest) <= 1.5 * STEP ? nearest : undefined;
    });
    if (points.includes(undefined) || new Set([home, ...points]).size < checkpoints + 1) continue;
    const all = [home, ...(points as Square[]), home];
    const total = all.slice(1).reduce((sum, to, index) => sum + from(all[index]!).get(to)!.blocks, 0);
    if (total <= 1.5 * wanted) loops.push({ points: points as Square[], blocks: total });
  }
  if (loops.length > 0) {
    // Any of them will do, and either way round, so the next course is another one.
    const { points, blocks } = loops[randomInt(loops.length)]!;
    return { checkpoints: (randomInt(2) === 0 ? points : points.reverse()).map(({ spot }) => spot), blocks };
  }

  const ways = from(home);
  const off = (square: Square) => Math.abs(ways.get(square)!.blocks - wanted / 2);
  const far = squares.reduce((best, square) => (off(square) < off(best) ? square : best));
  const blocks = 2 * ways.get(far)!.blocks;
  if (blocks < 0.7 * wanted) return undefined;
  const way: Square[] = [];
  for (let at: Square | undefined = far; at && at !== home; at = ways.get(at)!.back) way.unshift(at);
  const legs = (checkpoints + 1) / 2;
  const out = Array.from({ length: legs }, (_, index) => way[Math.round(((index + 1) * way.length) / legs) - 1]!.spot);
  return { checkpoints: [...out, ...out.slice(0, -1).reverse()], blocks };
}
