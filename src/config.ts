import { readFileSync } from "node:fs";
import * as z from "zod";

const id = z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/, "use lowercase letters, digits, - and _");
const playerName = z.string().regex(/^[A-Za-z0-9_]{1,16}$/, "not a valid Minecraft player name");
const resource = z.string().regex(/^[a-z0-9_.-]+:[a-z0-9_./-]+$/, "use a full id such as minecraft:bread");
const colour = z.enum(["yellow", "gold", "green", "aqua", "light_purple", "red", "blue", "white", "gray"]);
const command = z
  .string()
  .min(1)
  .max(1000)
  .regex(/^[^\r\n]+$/);

const place = z.strictObject({ dimension: resource, x: z.int(), y: z.int(), z: z.int() });

const event = z.strictObject({
  description: z.string().min(1).max(200),
  /** Commands may use {player}, which is always one configured player name. */
  steps: z
    .array(z.union([z.strictObject({ command }), z.strictObject({ wait_ms: z.int().min(0).max(10_000) })]))
    .min(1)
    .max(100),
  /** Always runs, also when a step fails. */
  cleanup: z.array(command).max(20).default([]),
  cooldown_s: z.int().min(0).default(60),
});

export const configSchema = z.strictObject({
  character: z.strictObject({
    name: z.string().regex(/^[A-Za-z0-9_ ]{1,24}$/),
    colour: colour.default("yellow"),
  }),
  /** Only these players are heard, and only these can be acted on. */
  players: z.array(playerName).min(1).max(50),
  places: z.record(id, place).default({}),
  /** Item id -> the most that one call may give. */
  items: z.record(resource, z.int().min(1).max(64)).default({}),
  events: z.record(id, event).default({}),
  /** Words or phrases the character must never say. Links and email addresses are always refused. */
  never_say: z.array(z.string().trim().min(2).max(40)).max(200).default([]),
  limits: z
    .strictObject({
      actions_per_minute: z.int().min(1).max(600).default(30),
      gifts_per_player_per_hour: z.int().min(0).default(6),
      heals_per_player_per_hour: z.int().min(0).default(6),
      moves_per_player_per_hour: z.int().min(0).default(12),
    })
    .prefault({}),
});

export type Config = z.infer<typeof configSchema>;

export function parseConfig(value: unknown): Config {
  return configSchema.parse(value);
}

export function loadConfig(path: string): Config {
  return parseConfig(JSON.parse(readFileSync(path, "utf8")));
}

/** Secrets come from files, never from arguments or from the environment itself. */
export function readSecret(path: string, minLength = 1): string {
  const value = readFileSync(path, "utf8").trim();
  if (value.length < minLength) throw new Error(`secret file is too short (need ${minLength}+ characters)`);
  return value;
}

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}
