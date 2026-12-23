import { setTimeout as sleep } from "node:timers/promises";
import * as z from "zod";
import type { Config } from "./config.ts";
import type { CommandRunner } from "./rcon.ts";

/** A refusal or failure that is safe to show to the model. */
export class ActionError extends Error {}

const FAILED =
  /^(?:Unknown or incomplete command|Incorrect argument|Expected |Invalid |No entity was found|No player was found|That player does not exist|That position is not loaded)|<--\[HERE\]/m;

/** Counts uses in a sliding window. */
export class RateLimiter {
  #uses = new Map<string, number[]>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  take(key: string, max: number, windowMs: number): boolean {
    const now = this.#now();
    const recent = (this.#uses.get(key) ?? []).filter((time) => now - time < windowMs);
    const allowed = recent.length < max;
    if (allowed) recent.push(now);
    this.#uses.set(key, recent);
    return allowed;
  }
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export type Action = {
  description: string;
  input: z.ZodObject;
  run(input: any): Promise<string>;
};

/** Every action that exists. There is no way to send a raw command. */
export function createActions(
  config: Config,
  rcon: CommandRunner,
  limiter = new RateLimiter(),
  settleMs = 1000,
): Record<string, Action> {
  const player = z.enum(config.players as [string, ...string[]]);
  let eventRunning = false;

  const command = async (text: string): Promise<string> => {
    const output = (await rcon.run(text)).trim();
    if (FAILED.test(output)) throw new ActionError(`the game refused: ${output.slice(0, 200)}`);
    return output;
  };
  const limit = (key: string, max: number, windowMs: number, message: string) => {
    if (!limiter.take(key, max, windowMs)) throw new ActionError(message);
  };
  const online = async (): Promise<string[]> => {
    const names = (await command("list")).split(":").slice(1).join(":").split(",");
    return names.map((name) => name.trim()).filter((name) => config.players.includes(name));
  };
  const requireOnline = async (name: string) => {
    if (!(await online()).includes(name)) throw new ActionError(`${name} is not online`);
  };
  const data = async (name: string, path: string) =>
    (await command(`data get entity ${name} ${path}`)).replace(/^.*?entity data: /s, "");

  const actions: Record<string, Action> = {
    say: {
      description: `Speak in game chat as ${config.character.name}. Leave out "to" to speak to everyone.`,
      input: z.strictObject({ text: z.string().min(1).max(300), to: player.optional() }),
      async run({ text, to }: { text: string; to?: string }) {
        const message = JSON.stringify([
          { text: `<${config.character.name}> `, color: config.character.colour },
          { text: text.replace(/[\p{C}§]/gu, " "), color: "white" },
        ]);
        if (to) {
          await requireOnline(to);
          await command(`tellraw ${to} ${message}`);
          return `said to ${to}`;
        }
        // An empty server is not a failure: the line was fine, there was just nobody to hear it.
        const output = (await rcon.run(`tellraw @a ${message}`)).trim();
        if (/^No player was found/.test(output)) return "nobody is online to hear that";
        if (FAILED.test(output)) throw new ActionError(`the game refused: ${output.slice(0, 200)}`);
        return "said to everyone";
      },
    },
    list_players: {
      description: "List which known players are online.",
      input: z.strictObject({}),
      async run() {
        return (await online()).join(", ") || "nobody is online";
      },
    },
    check_player: {
      description: "Read a player's health, food, level, position and dimension. Changes nothing.",
      input: z.strictObject({ player }),
      async run({ player: name }: { player: string }) {
        await requireOnline(name);
        const position = (await data(name, "Pos")).match(/-?\d+(?:\.\d+)?/g)?.map((n) => Math.floor(Number(n)));
        return JSON.stringify({
          player: name,
          health: Math.round(parseFloat(await data(name, "Health")) * 10) / 10,
          food: parseInt(await data(name, "foodLevel"), 10),
          level: parseInt(await data(name, "XpLevel"), 10),
          position,
          dimension: (await data(name, "Dimension")).replaceAll('"', ""),
        });
      },
    },
    heal: {
      description: "Heal a player over ten seconds, with brief protection.",
      input: z.strictObject({ player }),
      async run({ player: name }: { player: string }) {
        await requireOnline(name);
        limit(`heal:${name}`, config.limits.heals_per_player_per_hour, HOUR, `${name} has had enough healing this hour`);
        await command(`effect give ${name} minecraft:regeneration 10 2 true`);
        await command(`effect give ${name} minecraft:resistance 10 2 true`);
        return `healing ${name}`;
      },
    },
  };

  const places = Object.keys(config.places);
  if (places.length > 0) {
    actions["send_to_place"] = {
      description: "Move a player to a named place. Refuses if the landing spot is blocked or has no floor.",
      input: z.strictObject({ player, place: z.enum(places as [string, ...string[]]) }),
      async run({ player: name, place: placeName }: { player: string; place: string }) {
        await requireOnline(name);
        const { dimension, x, y, z: depth } = config.places[placeName]!;
        const inDimension = `execute in ${dimension}`;
        const floor = `${x} ${y - 1} ${depth}`;
        const forced = /^Marked/.test(await command(`${inDimension} run forceload add ${x} ${depth}`));
        try {
          await sleep(settleMs);
          const safe = await rcon.run(
            `${inDimension} if block ${x} ${y} ${depth} #minecraft:air if block ${x} ${y + 1} ${depth} #minecraft:air` +
              ` unless block ${floor} #minecraft:air unless block ${floor} minecraft:lava unless block ${floor} minecraft:water`,
          );
          if (!safe.includes("Test passed")) throw new ActionError(`${placeName} is not safe to land on right now`);
          await command(`effect give ${name} minecraft:resistance 30 4 true`);
          await command(`${inDimension} run tp ${name} ${x}.5 ${y} ${depth}.5`);
        } finally {
          if (forced) await rcon.run(`${inDimension} run forceload remove ${x} ${depth}`);
        }
        return `moved ${name} to ${placeName}`;
      },
    };
  }

  const items = Object.keys(config.items);
  if (items.length > 0) {
    actions["give_item"] = {
      description: `Give an approved item. Most per call: ${items.map((item) => `${item} ${config.items[item]}`).join(", ")}.`,
      input: z.strictObject({ player, item: z.enum(items as [string, ...string[]]), count: z.int().min(1).max(64) }),
      async run({ player: name, item, count }: { player: string; item: string; count: number }) {
        if (count > config.items[item]!) throw new ActionError(`at most ${config.items[item]} ${item} per gift`);
        await requireOnline(name);
        limit(`gift:${name}`, config.limits.gifts_per_player_per_hour, HOUR, `${name} has had enough gifts this hour`);
        await command(`give ${name} ${item} ${count}`);
        return `gave ${name} ${count} ${item}`;
      },
    };
  }

  const events = Object.keys(config.events);
  if (events.length > 0) {
    actions["run_event"] = {
      description:
        "Run a scripted event the server owner approved. " +
        events.map((name) => `${name}: ${config.events[name]!.description}`).join(" "),
      input: z.strictObject({ event: z.enum(events as [string, ...string[]]), player }),
      async run({ event: eventName, player: name }: { event: string; player: string }) {
        const event = config.events[eventName]!;
        const fill = (text: string) => text.replaceAll("{player}", name);
        await requireOnline(name);
        if (eventRunning) throw new ActionError("another event is still running");
        limit(`event:${eventName}`, 1, event.cooldown_s * 1000, `${eventName} is cooling down`);
        eventRunning = true;
        try {
          for (const step of event.steps) {
            if ("wait_ms" in step) await sleep(step.wait_ms);
            else await command(fill(step.command));
          }
        } finally {
          try {
            for (const text of event.cleanup) await rcon.run(fill(text));
          } finally {
            eventRunning = false;
          }
        }
        return `ran ${eventName} for ${name}`;
      },
    };
  }

  for (const action of Object.values(actions)) {
    const run = action.run;
    action.run = async (raw: unknown) => {
      const parsed = action.input.safeParse(raw);
      if (!parsed.success) throw new ActionError(z.prettifyError(parsed.error).slice(0, 500));
      limit("all", config.limits.actions_per_minute, MINUTE, "too many actions this minute, wait a moment");
      return run(parsed.data);
    };
  }
  return actions;
}
