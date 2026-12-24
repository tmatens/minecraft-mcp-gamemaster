import { readFileSync } from "node:fs";
import * as z from "zod";

const id = z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/, "use lowercase letters, digits, - and _");
const playerName = z.string().regex(/^[A-Za-z0-9_]{1,16}$/, "not a valid Minecraft player name");
const word = z.string().regex(/^[\p{L}\p{N}][\p{L}\p{N}_ -]{0,31}$/u, "use letters, digits, spaces, - and _");
const resource = z.string().regex(/^[a-z0-9_.-]+:[a-z0-9_./-]+$/, "use a full id such as minecraft:bread");
const colour = z.enum(["yellow", "gold", "green", "aqua", "light_purple", "red", "blue", "white", "gray"]);
const command = z
  .string()
  .min(1)
  .max(1000)
  .regex(/^[^\r\n]+$/);

/** A command by its first word, without the slash. */
const commandName = z.string().regex(/^[a-z0-9_-]{1,32}(?::[a-z0-9_-]{1,32})?$/, "use the name of a command without the slash, such as duel");
const expected = z.string().trim().min(1).max(200);

const place = z.strictObject({ dimension: resource, x: z.int(), y: z.int(), z: z.int() });

const point = z.strictObject({ x: z.int(), y: z.int(), z: z.int() });
export const track = z
  .strictObject({
    description: z.string().min(1).max(200),
    dimension: resource.default("minecraft:overworld"),
    /** The blocks a racer's feet are in at the start, at each checkpoint in order, and at the finish. */
    start: point,
    checkpoints: z.array(point).max(30).default([]),
    finish: point,
    /** How close to a point counts as reaching it, in blocks and in every direction. */
    radius: z.int().min(1).max(16).default(3),
    time_limit_s: z.int().min(10).max(900).default(300),
    max_players: z.int().min(1).max(10).default(4),
    /** Lets the record float over the finish as a text in the world. */
    record_sign: z.boolean().default(true),
  })
  .superRefine(({ start, checkpoints, finish, radius }, context) => {
    const points = [start, ...checkpoints, finish];
    points.slice(1).forEach((to, index) => {
      const from = points[index]!;
      if (Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z) > 2 * radius) return;
      context.addIssue({ code: "custom", message: `point ${index + 2} of ${points.length} is too close to the one before it: more than ${2 * radius} blocks apart, please` });
    });
  });

const MAX_EVENT_COMMANDS = 300;
/** The most a number may become when it is multiplied by the size of a team. The game stops at 1024 health. */
export const MAX_NUMBER = 1000;
/** In an event's commands: run once for every player who is still in the event. */
export const EACH_PLAYER = "{each_player}";

/** A question for the game. It only asks, so it cannot carry another command. */
const question = command
  .regex(/^execute (?:at \{(?:each_)?player\} )?(?:if|unless) /, 'a check starts with "execute if", "execute unless" or "execute at {player} if"')
  .refine((text) => !/\b(?:run|function)\b/.test(text), "a check only asks, so it cannot contain run or function");

const event = z
  .strictObject({
    description: z.string().min(1).max(200),
    /**
     * Commands the server must have, for an event that uses a plugin. While one is missing, the
     * character does not see the event.
     */
    requires: z.array(commandName).max(5).default([]),
    /**
     * A question each player must answer with a click on Yes before the event starts, for an event that
     * can hurt or annoy. The gateway asks it, so the character cannot be talked out of it. It may use
     * the numbers, as in "Launch you {blocks} blocks up?", and the yes is for those numbers only.
     */
    consent: z.string().min(1).max(200).optional(),
    /**
     * More than 1 lets players do the event together. {player} is then the first of them who is still
     * in, and a command or check with {each_player} runs once for every one who is still in. Who dies
     * or leaves is out, and the event stops when nobody is left.
     */
    max_players: z.int().min(1).max(10).default(1),
    /**
     * Whole numbers the character may choose, each inside the range given here, so one event can be
     * made easier or harder. A command uses one as {name}. "per_player" multiplies it by the number of
     * players who take part, up to 1000, so a boss is as hard for three as it is for one.
     */
    numbers: z.record(id, z.strictObject({ min: z.int().min(0).max(MAX_NUMBER), max: z.int().min(0).max(MAX_NUMBER), per_player: z.boolean().default(false) })).default({}),
    /**
     * Things the character may pick from a list, used as {name}: option -> the text that goes into the
     * command. The character sees the option names only. An option may be a whole command.
     */
    choices: z.record(id, z.record(id, command).refine((options) => Object.keys(options).length > 0, "needs an option")).default({}),
    /**
     * Words the character makes up, such as a name for a boss: letters, digits, spaces, - and ' only,
     * so they cannot end a string or start a command. The words in never_say are refused here too.
     */
    texts: z.record(id, z.strictObject({ max_length: z.int().min(1).max(40) })).default({}),
    /**
     * Commands may use {player}, which is always one configured player name, and the numbers above.
     * "times" repeats a command: a fixed count, or the name of a number.
     *
     * "expect" is what the answer to a command contains when it worked, or a list of such texts. With
     * any other answer the event breaks off. The game's own refusals are recognised without it.
     *
     * A "check" is a command that asks the game a yes-or-no question, written as "execute if ..." or
     * "execute unless ...", with "at {player}" in between when the place matters. The character is told only the count under the name in "as" (0 for no),
     * never the game's own words. "end_event_if" stops the event there and goes to the cleanup, so a
     * fight can end when the boss is gone and need not run out its clock. In a long event every check
     * that has been reached is asked again every two seconds during the waits after it.
     */
    steps: z
      .array(
        z.union([
          z.strictObject({
            command,
            times: z.union([z.int().min(1).max(50), id]).default(1),
            expect: z.union([expected.transform((text) => [text]), z.array(expected).min(1).max(5)]).optional(),
          }),
          z.strictObject({ wait_ms: z.int().min(0).max(10_000) }),
          z.strictObject({
            check: question,
            as: id,
            end_event_if: z.enum(["none", "some"]).optional(),
          }),
        ]),
      )
      .min(1)
      .max(100),
    /**
     * Runs once a second during the waits of a long event, for things that must keep up, such as a
     * boss bar. What the game answers is ignored, so a check does not belong here.
     */
    repeat: z.array(command).max(5).default([]),
    /**
     * Things that happen once, when a question gets a yes, such as a surprise when a boss is nearly
     * beaten. Asked once a second during the waits of a long event, after "repeat". The fight does
     * not break off when one fails. What a moment changes, the cleanup must put back.
     */
    moments: z
      .array(
        z.strictObject({
          when: question,
          steps: z.array(z.union([z.strictObject({ command }), z.strictObject({ wait_ms: z.int().min(0).max(5000) })])).min(1).max(10),
        }),
      )
      .max(3)
      .default([]),
    /**
     * What makes a fight easier or harder, from level 1 up. The gateway picks the entry for the level
     * of the player, or the lowest level in a team, so the character cannot get it wrong. Each entry
     * sets the same numbers and choices. "prize" is a hint for the character about a fitting reward.
     */
    levels: z
      .array(z.strictObject({ numbers: z.record(id, z.int()).default({}), choices: z.record(id, id).default({}), prize: z.string().min(1).max(120).optional() }))
      .max(20)
      .default([]),
    /** For an event with levels: the checks that mean a win, such as {"stayed": "some", "left": "none"}. */
    won: z.record(id, z.enum(["none", "some"])).default({}),
    /** Runs before the first step, to clear what an earlier event left, and always at the end, also when a step fails. */
    cleanup: z.array(command).max(20).default([]),
    cooldown_s: z.int().min(0).default(60),
  })
  .superRefine((value, context) => {
    if (Object.keys(value.numbers).length > 4) context.addIssue({ code: "custom", message: "at most 4 numbers" });
    if (Object.keys(value.choices).length > 10) context.addIssue({ code: "custom", message: "at most 10 choices" });
    if (Object.keys(value.texts).length > 3) context.addIssue({ code: "custom", message: "at most 3 texts" });
    const names = [value.numbers, value.choices, value.texts].flatMap((group) => Object.keys(group));
    for (const taken of ["player", "each_player"]) {
      if (names.includes(taken)) context.addIssue({ code: "custom", message: `"${taken}" is taken` });
    }
    if (new Set(names).size < names.length) context.addIssue({ code: "custom", message: "numbers, choices and texts need different names" });
    const keys = (level: { numbers: object; choices: object }) => JSON.stringify([Object.keys(level.numbers).sort(), Object.keys(level.choices).sort()]);
    for (const [index, level] of value.levels.entries()) {
      const wrong = (message: string) => context.addIssue({ code: "custom", message: `level ${index + 1}: ${message}` });
      if (keys(level) !== keys(value.levels[0]!)) wrong("sets other things than level 1");
      for (const [name, number] of Object.entries(level.numbers)) {
        const range = Object.hasOwn(value.numbers, name) ? value.numbers[name]! : undefined;
        if (!range || number < range.min || number > range.max) wrong(`${name} is not a number of this event, or is out of its range`);
      }
      for (const [name, option] of Object.entries(level.choices)) {
        if (!Object.hasOwn(value.choices, name) || !Object.hasOwn(value.choices[name]!, option)) wrong(`${name} ${option} is not a choice of this event`);
      }
    }
    const asked = value.steps.flatMap((step) => ("check" in step ? [step.as] : []));
    if (value.levels.length > 0 && Object.keys(value.won).length === 0) context.addIssue({ code: "custom", message: 'levels need "won"' });
    for (const name of Object.keys(value.won)) if (!asked.includes(name)) context.addIssue({ code: "custom", message: `won: there is no check called ${name}` });
    let commands = 0;
    const optionForEach = Object.values(value.choices).some((options) => Object.values(options).some((text) => text.includes(EACH_PLAYER)));
    /** How often one command may run for a full team. A choice can bring {each_player} with it. */
    const players = (text: string) => (text.includes(EACH_PLAYER) || (optionForEach && text.includes("{")) ? value.max_players : 1);
    for (const [name, range] of Object.entries(value.numbers)) {
      if (range.min > range.max) context.addIssue({ code: "custom", message: `${name}: min is above max` });
    }
    for (const step of value.steps) {
      if ("check" in step) commands += players(step.check);
      if (!("command" in step)) continue;
      const range = typeof step.times === "string" ? value.numbers[step.times] : undefined;
      if (typeof step.times === "string" && !range) {
        context.addIssue({ code: "custom", message: `times: there is no number called ${step.times}` });
      }
      const most = range ? Math.min(range.max * (range.per_player ? value.max_players : 1), MAX_NUMBER) : 0;
      commands += (typeof step.times === "number" ? step.times : most) * players(step.command);
    }
    for (const [index, moment] of value.moments.entries()) {
      const waits = moment.steps.reduce((total, step) => total + ("wait_ms" in step ? step.wait_ms : 0), 0);
      if (waits > 5000) context.addIssue({ code: "custom", message: `moment ${index + 1} may wait 5000 ms in total` });
      for (const step of moment.steps) if ("command" in step) commands += players(step.command);
    }
    if (commands > MAX_EVENT_COMMANDS) {
      context.addIssue({ code: "custom", message: `an event may run at most ${MAX_EVENT_COMMANDS} commands` });
    }
  });

const tradeCount = z.int().min(1).max(64);

export const configSchema = z.strictObject({
  character: z.strictObject({
    name: z.string().regex(/^[A-Za-z0-9_ ]{1,24}$/),
    colour: colour.default("yellow"),
    /**
     * The tag of a creature or armour stand in the world that is the character's body. It turns to
     * face a player nearby who writes in chat.
     */
    body: z.string().regex(/^[A-Za-z0-9_.-]{1,32}$/, "use the tag you gave it").optional(),
    /** Said once in game chat when a player is online and nobody has been playing the character for two minutes. */
    away_message: z.string().min(1).max(200).optional(),
    /**
     * Said in game chat when the session reports that it cannot reach Claude, with what the owner
     * should do about it. Everybody on the server reads these, so keep passwords and addresses out.
     */
    problem_messages: z
      .strictObject({
        login_missing: z.string().min(1).max(200).default("I am not signed in to Claude yet. Server owner: run \"claude /login\" where my session runs."),
        login_expired: z.string().min(1).max(200).default("My Claude login has expired. Server owner: run \"claude /login\" where my session runs."),
        usage_limit: z.string().min(1).max(200).default("My owner's Claude usage limit is reached. I will be back when it resets."),
      })
      .prefault({}),
  }),
  /** Only these players are heard, and only these can be acted on. */
  players: z.array(playerName).min(1).max(50),
  places: z.record(id, place).default({}),
  /** Item id -> the most that one call may give. */
  items: z.record(resource, z.int().min(1).max(64)).default({}),
  /** Effects the character may give, with the longest time and the strength. Leave out the ones you do not want. */
  effects: z
    .record(resource, z.strictObject({ max_seconds: z.int().min(1).max(600), level: z.int().min(1).max(5).default(1) }))
    .default({}),
  /** Sounds and particle effects the character may use, by full id. Harmless, but your choice. */
  sounds: z.array(resource).max(50).default([]),
  particles: z.array(resource).max(50).default([]),
  /** Changes that everybody on the server feels. Off unless you turn them on. */
  world: z.strictObject({ time: z.boolean().default(false), weather: z.boolean().default(false) }).prefault({}),
  events: z.record(id, event).default({}),
  /** The fight level each player starts at, for events with levels. Without it that is 1. */
  start_levels: z.record(playerName, z.int().min(1).max(20)).default({}),
  /** Courses for races. */
  tracks: z.record(id, track).default({}),
  /** Whether a race may also run on a course the gateway makes up where the players stand. It places no blocks. */
  quick_races: z.boolean().default(true),
  /**
   * After a click in a menu, the game tells the player "Triggered [gm_pick]". The only way to hide it
   * is the game rule send_command_feedback, which also hides what the game answers to any other
   * command a player types. Commands over RCON are answered as always.
   */
  quiet_menus: z.boolean().default(false),
  /**
   * Whether the character may look at the blocks around a player and into chests within 5 blocks of
   * them. It also sees a chest that belongs to somebody else, so it is off unless you turn it on.
   */
  look_nearby: z.boolean().default(false),
  /** Swaps the character may offer, at your price. The player gives "takes" and gets "gives". */
  trades: z
    .record(id, z.strictObject({ takes: z.strictObject({ item: resource, count: tradeCount }), gives: z.strictObject({ item: resource, count: tradeCount }) }))
    .default({}),
  /** What players call each other in chat, so "take me to Rob" counts as asking to go to Robin_Test. */
  nicknames: z.record(playerName, z.array(word).max(10)).default({}),
  /** Words a player can write to ask to be brought to any other player, such as "regroup". */
  gather_words: z.array(word).max(10).default([]),
  /** Words or phrases the character must never say. Links and email addresses are always refused. */
  never_say: z.array(z.string().trim().min(2).max(40)).max(200).default([]),
  limits: z
    .strictObject({
      actions_per_minute: z.int().min(1).max(600).default(30),
      gifts_per_player_per_hour: z.int().min(0).default(6),
      heals_per_player_per_hour: z.int().min(0).default(6),
      moves_per_player_per_hour: z.int().min(0).default(12),
      effects_per_player_per_hour: z.int().min(0).default(12),
      rescues_per_player_per_hour: z.int().min(0).default(6),
      world_changes_per_hour: z.int().min(0).default(6),
      /** Searches for the nearest structure or biome. They are slow for the server, so few. */
      lookups_per_hour: z.int().min(0).default(12),
      /** Looks at the blocks and chests around a player. Each one takes the server a few dozen quick questions. */
      looks_per_player_per_hour: z.int().min(0).default(20),
      trades_per_player_per_hour: z.int().min(0).default(6),
      /** Experience levels in one gift. 0 turns the action off. They count as gifts. */
      levels_per_gift: z.int().min(0).max(100).default(0),
      /** Treasure hunts put a barrel with approved items into the world for a while. 0 turns them off. */
      treasure_hunts_per_hour: z.int().min(0).max(60).default(0),
      /** Events passed to the session. More than this is dropped before the model sees it. */
      heard_per_player_per_minute: z.int().min(1).max(600).default(12),
      heard_per_minute: z.int().min(1).max(600).default(40),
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
