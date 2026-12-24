import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import * as z from "zod";
import { type Config, track as trackShape } from "./config.ts";
import { layOut, type Length } from "./course.ts";
import { groundAt, type Spot } from "./ground.ts";
import type { CommandRunner } from "./rcon.ts";
import type { EventWatch } from "./watch.ts";

export type Track = Config["tracks"][string];

const stored = z.record(
  z.string(),
  z.strictObject({
    /** Which course the times are for. A changed course starts with no records. */
    course: z.string(),
    /** The course itself, when the gateway made it up. */
    track: trackShape.optional(),
    best: z.record(z.string(), z.strictObject({ ms: z.int().min(0), day: z.string() })),
  }),
);

/** The name of the course that was made up last. The space keeps it apart from every track in the config. */
export const QUICK = "quick course";
/** The most seconds one player may start before another. */
export const MAX_HEAD_START = 60;
/** How far from the start a racer may stand when the race is called, in blocks. */
const CALL_DISTANCE = 16;
/** The game moves in steps of this length, so a smaller difference decides nothing. */
const TICK_MS = 50;
/** Faster than anything a player can ride or fly. Whoever covers more between two looks was moved. */
const MOST_BLOCKS_PER_SECOND = 100;

const minus = (a: Spot, b: Spot): Spot => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: Spot, b: Spot) => a.x * b.x + a.y * b.y + a.z * b.z;
const along = (from: Spot, to: Spot, part: number): Spot => {
  const way = minus(to, from);
  return { x: from.x + way.x * part, y: from.y + way.y * part, z: from.z + way.z * part };
};
/** The middle of a block, where a player who stands on it is. */
const middle = (spot: Spot): Spot => ({ x: spot.x + 0.5, y: spot.y, z: spot.z + 0.5 });

/** How much of the way from one place to another it takes to come within reach of a point: 0 to 1, or undefined. */
export function reaches(from: Spot, to: Spot, point: Spot, radius: number): number | undefined {
  const [way, off] = [minus(to, from), minus(from, point)];
  const outside = dot(off, off) - radius * radius;
  if (outside <= 0) return 0;
  const length = dot(way, way);
  const towards = dot(way, off);
  const root = towards * towards - length * outside;
  if (length === 0 || root < 0) return undefined;
  const part = (-towards - Math.sqrt(root)) / length;
  return part >= 0 && part <= 1 ? part : undefined;
}

/** Which way to turn, for somebody who faces this way. The game counts 0 as south and 90 as west. */
export function arrow(way: { x: number; z: number }, facing: number): string {
  const turn = (Math.atan2(-way.x, way.z) * 180) / Math.PI - facing;
  return "↑↗→↘↓↙←↖"[((Math.round(turn / 45) % 8) + 8) % 8]!;
}

export function clock(ms: number): string {
  const hundredths = Math.round(ms / 10);
  const seconds = ((hundredths % 6000) / 100).toFixed(2);
  return hundredths < 6000 ? `${seconds} s` : `${Math.floor(hundredths / 6000)}:${seconds.padStart(5, "0")} min`;
}

type Racer = {
  name: string;
  /** When this racer may go, on the gateway's own clock. */
  go: number;
  /** The next point to reach: 0 is the start, the last one is the finish. */
  next: number;
  last?: { at: number; spot: Spot } | undefined;
  finished?: number;
  /** What the screen showed last, so nothing is sent twice. */
  shown?: number;
};

/**
 * Races over a course the owner set out: a start, checkpoints in order, and a finish. The gateway
 * looks where everybody is many times a second and works out when they came within reach of a point,
 * so the character never has to judge a finish. The records are kept in a file.
 */
export class Races {
  readonly #rcon: CommandRunner;
  /** The tracks from the config, and the course that was made up last. */
  readonly #tracks: Record<string, Track>;
  readonly #path: string | undefined;
  readonly #lookMs: number;
  readonly #secondMs: number;
  #records: z.infer<typeof stored>;
  #stop = false;

  constructor(rcon: CommandRunner, tracks: Record<string, Track>, path?: string, times: { lookMs?: number; secondMs?: number } = {}) {
    this.#rcon = rcon;
    this.#tracks = { ...tracks };
    this.#path = path;
    this.#lookMs = times.lookMs ?? 50;
    this.#secondMs = times.secondMs ?? 1000;
    this.#records = path && existsSync(path) ? stored.parse(JSON.parse(readFileSync(path, "utf8"))) : {};
    const quick = this.#records[QUICK]?.track;
    if (quick) this.#tracks[QUICK] = quick;
  }

  has(track: string): boolean {
    return Object.hasOwn(this.#tracks, track);
  }

  /**
   * Makes up a course over open ground that begins and ends where a player stands. It takes the
   * place of the last one. Says what is wrong when there is none.
   */
  async makeUp(player: string, length: Length): Promise<string | undefined> {
    const here = await this.#where("minecraft:overworld", player);
    if (!here) return `${player} is not in the overworld, or is in creative or spectator mode`;
    const [x, depth] = [Math.floor(here.x), Math.floor(here.z)];
    const start = await groundAt(this.#rcon, x, depth);
    if (!start || Math.abs(start.y - here.y) > 2) return `${player} has to stand on open ground, not under a roof, in a cave or in water`;
    const course = await layOut(start, length, (toX, toZ) => groundAt(this.#rcon, toX, toZ));
    if (!course) return "there is not enough open land to walk on here: too steep, too much water, or not loaded; try a shorter course or another place";
    const made = trackShape.parse({
      description: `A ${length} course.`,
      start,
      checkpoints: course.checkpoints,
      finish: start,
      radius: 4,
      // Two blocks a second is a slow walk.
      time_limit_s: Math.round(course.blocks / 2) + 30,
      max_players: 10,
      record_sign: false,
    });
    this.#tracks[QUICK] = made;
    this.#save({ ...this.#records, [QUICK]: { course: this.#course(QUICK), track: made, best: {} } });
    return undefined;
  }

  /** Whether a player is near the start and in a game mode that can race. */
  async ready(track: string, player: string): Promise<boolean> {
    const course = this.#tracks[track]!;
    const spot = await this.#where(course.dimension, player);
    const off = spot && minus(spot, middle(course.start));
    return off !== undefined && Math.sqrt(dot(off, off)) <= CALL_DISTANCE;
  }

  /** The best time of each player on a track, fastest first. */
  best(track: string): { player: string; ms: number; day: string }[] {
    const kept = Object.hasOwn(this.#records, track) ? this.#records[track] : undefined;
    if (kept?.course !== this.#course(track)) return [];
    return Object.entries(kept.best)
      .map(([player, { ms, day }]) => ({ player, ms, day }))
      .sort((a, b) => a.ms - b.ms);
  }

  /** Ends the running race early. */
  stop(): void {
    this.#stop = true;
  }

  /** Runs a race from the countdown to the end and says how it went. The caller has started the watch. */
  async run(track: string, players: readonly string[], headStarts: Readonly<Record<string, number>>, watch: EventWatch): Promise<string> {
    this.#stop = false;
    const course = this.#tracks[track]!;
    const points = [course.start, ...course.checkpoints, course.finish].map(middle);
    const most = Math.max(...players.map((name) => headStarts[name] ?? 0));
    const first = performance.now() + 3 * this.#secondMs;
    const racers: Racer[] = players.map((name) => ({ name, go: first + (most - (headStarts[name] ?? 0)) * this.#secondMs, next: 0 }));
    const until = first + (most + course.time_limit_s) * this.#secondMs;
    const racing = () => racers.filter(({ name, finished }) => finished === undefined && watch.playing.includes(name));
    let silent = 0;
    while (racing().length > 0 && !this.#stop && !watch.reason && performance.now() < until) {
      for (const racer of racing()) {
        const before = performance.now();
        const spot = await this.#where(course.dimension, racer.name).then(
          (found) => ((silent = 0), found),
          (error: Error) => {
            // One lost answer is no reason to call off a race.
            if (++silent >= 3) throw error;
            return undefined;
          },
        );
        const at = (before + performance.now()) / 2;
        if (spot) await this.#follow(racer, points, course, { at, spot });
        else racer.last = undefined;
        await this.#show(racer, points, course);
      }
      await sleep(this.#lookMs);
    }
    return this.#result(track, points.length - 1, racers, watch);
  }

  /** Where a player is: undefined in another dimension, in creative or spectator mode, or when not there. */
  async #where(dimension: string, player: string): Promise<Spot | undefined> {
    const who = `@a[name=${player},distance=0..,gamemode=!creative,gamemode=!spectator]`;
    const answer = await this.#rcon.run(`execute in ${dimension} as ${who} run data get entity @s Pos`);
    const found = /entity data: \[(-?[\d.]+(?:E-?\d+)?)d, (-?[\d.]+(?:E-?\d+)?)d, (-?[\d.]+(?:E-?\d+)?)d\]/.exec(answer);
    return found ? { x: Number(found[1]), y: Number(found[2]), z: Number(found[3]) } : undefined;
  }

  /** Takes a racer from the last look to this one, through every point on the way. */
  async #follow(racer: Racer, points: Spot[], course: Track, now: { at: number; spot: Spot }): Promise<void> {
    let from = racer.last ?? now;
    racer.last = now;
    if (now.at < racer.go) return;
    // What happened before the signal does not count.
    if (from.at < racer.go) from = { at: racer.go, spot: along(from.spot, now.spot, (racer.go - from.at) / (now.at - from.at)) };
    const way = minus(now.spot, from.spot);
    if (Math.sqrt(dot(way, way)) > Math.max(8, ((now.at - from.at) / 1000) * MOST_BLOCKS_PER_SECOND)) from = now;
    while (racer.next < points.length) {
      const part = reaches(from.spot, now.spot, points[racer.next]!, course.radius);
      if (part === undefined) return;
      from = { at: from.at + (now.at - from.at) * part, spot: along(from.spot, now.spot, part) };
      const passed = racer.next++;
      if (racer.next === points.length) {
        racer.finished = from.at;
        await this.#title(racer.name, "Finish!", "gold", clock(from.at - racer.go));
        await this.#sound(racer.name, "minecraft:ui.toast.challenge_complete", 1);
      } else if (passed > 0) await this.#sound(racer.name, "minecraft:entity.experience_orb.pickup", 1);
    }
  }

  /** The countdown, then the time and the way to the next point. Only for show, so a failure is let go. */
  async #show(racer: Racer, points: Spot[], course: Track): Promise<void> {
    if (racer.finished !== undefined) return;
    const gone = performance.now() - racer.go;
    const second = Math.floor(gone / this.#secondMs);
    if (second === racer.shown) return;
    const first = racer.shown === undefined;
    const started = first || racer.shown! < 0;
    racer.shown = second;
    const { name } = racer;
    if (first) await this.#send(`title ${name} times 0 15 10`);
    if (second < -3) return this.#bar(name, `You start in ${-second}`);
    if (second < 0) {
      await this.#title(name, String(-second), "yellow");
      return this.#sound(name, "minecraft:block.note_block.hat", 1);
    }
    if (started) {
      await this.#title(name, "GO!", "green");
      await this.#sound(name, "minecraft:block.note_block.pling", 2);
    }
    const next = racer.next === 0 ? "back to the start" : racer.next === points.length - 1 ? "finish" : `checkpoint ${racer.next} of ${points.length - 2}`;
    const to = points[racer.next]!;
    let way = "";
    if (racer.last) {
      const facing = /entity data: \[(-?[\d.]+(?:E-?\d+)?)f,/.exec(await this.#rcon.run(`data get entity ${name} Rotation`).catch(() => ""))?.[1];
      const off = minus(to, racer.last.spot);
      way = ` · ${facing === undefined ? "" : `${arrow(off, Number(facing))} `}${Math.round(Math.hypot(off.x, off.z))} blocks`;
    }
    await this.#bar(name, `${second} s · ${next}${way}`);
    // A tall column, so it shows over a hill and between trees.
    await this.#send(`execute in ${course.dimension} run particle minecraft:end_rod ${to.x} ${to.y + 7} ${to.z} 0.2 4 0.2 0.01 60 force ${name}`);
  }

  async #send(command: string): Promise<void> {
    await this.#rcon.run(command).catch(() => "");
  }

  #bar(player: string, text: string): Promise<void> {
    return this.#send(`title ${player} actionbar ${JSON.stringify({ text })}`);
  }

  #sound(player: string, sound: string, pitch: number): Promise<void> {
    return this.#send(`execute at ${player} run playsound ${sound} master ${player} ~ ~ ~ 1 ${pitch}`);
  }

  async #title(player: string, text: string, color: string, below?: string): Promise<void> {
    if (below) {
      await this.#send(`title ${player} times 0 60 10`);
      await this.#send(`title ${player} subtitle ${JSON.stringify({ text: below })}`);
    }
    await this.#send(`title ${player} title ${JSON.stringify({ text, color })}`);
  }

  async #result(track: string, finish: number, racers: Racer[], watch: EventWatch): Promise<string> {
    const before = this.best(track);
    const done = racers.filter((racer) => racer.finished !== undefined).sort((a, b) => a.finished! - b.finished!);
    const lines: string[] = [];
    let place = 0;
    for (const [index, { name, go, finished }] of done.entries()) {
      const previous = done[index - 1];
      const tied = previous !== undefined && finished! - previous.finished! < TICK_MS;
      if (!tied) place = index + 1;
      const ms = Math.round(finished! - go);
      const own = before.find(({ player }) => player === name);
      const top = before[0];
      this.#keep(track, name, ms);
      const best = this.best(track)[0]!;
      const news =
        best.player === name && best.ms === ms && (!top || ms < top.ms)
          ? top ? `new track record, the old one was ${clock(top.ms)} by ${top.player}` : "the first track record"
          : !own ? "their first time here" : ms < own.ms ? `their own best, before it was ${clock(own.ms)}` : `their own best is ${clock(own.ms)}`;
      lines.push(`${place}. ${name} ${clock(ms)}${tied ? " (a tie)" : ""} (${news})`);
    }
    for (const { name, finished, next } of racers) {
      if (finished !== undefined) continue;
      const why = watch.out.get(name) ?? (this.#stop || watch.reason ? "the race was stopped" : "the time was up");
      const reached = next < 2 ? "before the first point" : `after point ${next - 1} of ${finish}`;
      lines.push(`${name} did not finish: ${why}, ${reached}`);
    }
    if (done.length > 0 && this.#tracks[track]!.record_sign) await this.#sign(track);
    return `the race on ${track} is over: ${lines.join("; ")}`;
  }

  #course(track: string): string {
    const { dimension, start, checkpoints, finish, radius } = this.#tracks[track]!;
    return createHash("sha256").update(JSON.stringify([dimension, start, checkpoints, finish, radius])).digest("hex").slice(0, 16);
  }

  /** Remembers a time if it is the player's best. */
  #keep(track: string, player: string, ms: number): void {
    const best = Object.fromEntries(this.best(track).map((one) => [one.player, { ms: one.ms, day: one.day }]));
    if (best[player] && best[player].ms <= ms) return;
    best[player] = { ms, day: new Date().toISOString().slice(0, 10) };
    const made = this.#records[track]?.track;
    this.#save({ ...this.#records, [track]: { course: this.#course(track), ...(made ? { track: made } : {}), best } });
  }

  #save(records: z.infer<typeof stored>): void {
    this.#records = records;
    if (!this.#path) return;
    const temporary = `${this.#path}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(this.#records, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, this.#path);
  }

  /** Lets the record float over the finish. Somebody just finished there, so the game has the place loaded. */
  async #sign(track: string): Promise<void> {
    const best = this.best(track)[0];
    if (!best) return;
    const { dimension, finish } = this.#tracks[track]!;
    const { x, y, z: depth } = middle(finish);
    const tag = `gm_race_${track}`;
    await this.#send(`execute in ${dimension} run kill @e[type=minecraft:text_display,tag=${tag}]`);
    await this.#send(
      `execute in ${dimension} run summon minecraft:text_display ${x} ${y + 3} ${depth} {Tags:["${tag}"],billboard:"center",` +
        `text:[{text:"Record: ${clock(best.ms)}",color:"gold"},{text:"\\n${best.player}",color:"white"}]}`,
    );
  }
}
