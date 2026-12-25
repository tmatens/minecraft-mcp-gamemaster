import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { type Action, createActions, faceCommand, RateLimiter } from "../src/actions.ts";
import { parseConfig } from "../src/config.ts";
import { Consent } from "../src/consent.ts";
import { parseLine } from "../src/events.ts";
import { JumpWatch } from "../src/jump.ts";
import { Menus } from "../src/menu.ts";
import { Races } from "../src/race.ts";
import { Rcon } from "../src/rcon.ts";
import { Requirements } from "../src/requires.ts";
import { TreasureHunt } from "../src/treasure.ts";
import { GROUND, PLAYERS, Stage } from "./stage.ts";

// The gateway's own actions against the Minecraft version in examples/compose.yml. See "Updates" in the README.

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").trim();
const example = JSON.parse(read("../examples/config.json"));
// The events are the example's own, with short waits. The gateway looks every two seconds whether a fight is over.
const quicker = (step: { wait_ms?: number }) => (step.wait_ms === undefined ? step : { wait_ms: Math.min(step.wait_ms, 2000) });
const events = Object.fromEntries(Object.entries<any>(example.events).map(([name, event]) => [name, { ...event, steps: event.steps.map(quicker) }]));
const spot = (x: number) => ({ x, y: GROUND, z: 0 });
const config = parseConfig({
  ...example,
  events,
  places: { home: { dimension: "minecraft:overworld", x: 5, y: GROUND, z: 5 } },
  quiet_menus: true,
  tracks: {
    meadow: { description: "A straight line.", start: spot(0), checkpoints: [spot(8)], finish: spot(16), time_limit_s: 20 },
  },
});

const [alex, robin] = PLAYERS;
const rcon = new Rcon({ host: "127.0.0.1", port: Number(process.env["RCON_PORT"] ?? 25575), password: read("../examples/secrets/rcon_password") });
const stage = new Stage(rcon);
const told: string[] = [];
const announce = (_player: string, text: string) => void told.push(text);

const clicks: ((index: number) => string)[] = [];
const menus = new Menus(stage, () => {}, config.quiet_menus);
const consent = new Consent({
  show: async (player, title, text, options, picked) => {
    clicks.push(picked!);
    return menus.show(player, title, text, options, picked);
  },
});
const treasure = new TreasureHunt(stage, PLAYERS, announce);
const races = new Races(stage, config.tracks);
const jumps = new JumpWatch(stage, announce);
const limiter = new RateLimiter();
limiter.take = () => true;
const actions = createActions(config, stage, { limiter, settleMs: 100, menus, consent, treasure, races, jumps, requirements: new Requirements(stage, config.events) });

const did = new Set<string>();
async function act(name: string, input: object = {}): Promise<string> {
  did.add(name);
  const action: Action | undefined = actions[name];
  assert.ok(action, `there is no action ${name}`);
  return action.run(input);
}
const count = async (selector: string) => Number(/count: (\d+)/i.exec(await stage.tell(`execute if entity ${selector}`))?.[1] ?? 0);
/** Asks again and again until the answer fits. */
async function until(what: string, fits: () => Promise<boolean>, seconds = 10): Promise<void> {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(100)) if (await fits()) return;
  assert.fail(`waited ${seconds} seconds in vain for: ${what}`);
}
describe("on a real server", () => {
  before(() => stage.setUp());
  beforeEach(() => stage.clear());
  after(() => rcon.close());

  test("talking, titles, sounds and particles", async () => {
    await act("say", { text: "Hello there!" });
    await act("say", { text: "Hello there!", to: alex });
    await act("show_title", { text: "Well done" });
    await act("show_title", { text: "Well done", to: alex });
    await assert.rejects(act("roll_dice", { sides: 6 }), /nobody is online/);
    for (const sound of config.sounds) await act("play_sound", { sound, to: alex });
    for (const particle of config.particles) await act("show_particles", { particle, player: alex });
    await stage.run(faceCommand("body", alex));
  });

  test("a player's state", async () => {
    assert.equal(await act("list_players"), PLAYERS.join(", "));
    await stage.tell(`item replace entity @e[type=minecraft:mannequin,tag=${alex}] armor.feet with minecraft:leather_boots[minecraft:enchantments={"minecraft:feather_falling":2}]`);
    const state = JSON.parse(await act("check_player", { player: alex }));
    assert.deepEqual([state.health, state.position], [20, [0, GROUND, 0]]);
    const gear = JSON.parse(await act("check_gear", { player: alex }));
    assert.deepEqual([gear.head, gear.feet], ["nothing", "minecraft:leather_boots (enchanted)"]);
    assert.deepEqual(JSON.parse(await act("count_items", { player: alex, items: ["minecraft:arrow"] })).counts, { "minecraft:arrow": 64 });
  });

  test("gifts, effects and help", async () => {
    for (const item of Object.keys(config.items)) await act("give_item", { player: alex, item, count: 1 });
    await act("give_levels", { player: alex, levels: 2 });
    await act("heal", { player: alex });
    await act("feed", { player: alex });
    for (const effect of Object.keys(config.effects)) {
      await act("give_effect", { player: alex, effect, seconds: 30 });
      assert.equal(await count(`@e[tag=${alex},nbt={active_effects:[{id:"${effect}"}]}]`), 1, effect);
    }
    await stage.tell(`summon minecraft:zombie 3 ${GROUND} 3 {Tags:["wild"],NoAI:1b}`);
    await stage.tell(`summon minecraft:zombie 3 ${GROUND} 3 {Tags:["wild","kept"],NoAI:1b,PersistenceRequired:1b}`);
    await act("shoo_monsters", { player: alex });
    await until("the zombie to vanish", async () => (await count("@e[tag=wild]")) === 1);
    assert.equal(await count("@e[tag=kept]"), 1);
  });

  test("time, weather and the way to places", async () => {
    for (const time of ["day", "noon", "night", "midnight"]) await act("set_time", { time });
    for (const weather of ["rain", "thunder", "clear"]) await act("set_weather", { weather });
    assert.equal(JSON.parse(await act("locate", { player: alex, kind: "biome", what: "minecraft:plains" })).blocks_away, 0);
  });

  test("moving a player, after a yes", async () => {
    await act("send_to_place", { player: alex, place: "home" });
    assert.equal(await count(`@e[tag=${alex},x=5,y=${GROUND},z=5,dx=0,dy=1,dz=0]`), 1);
    assert.match(await act("send_to_player", { player: alex, to: robin }), /^waiting for a yes/);
    clicks.pop()!(0);
    assert.match(await act("send_to_player", { player: alex, to: robin }), /^moved/);
    await assert.rejects(act("send_to_last_death", { player: alex }), /no death on record/);
  });

  test("a menu and a trade", async () => {
    assert.match(await act("show_menu", { player: alex, title: "Menu", text: "Pick one", options: ["Boss fight", 'A "quoted" one'] }), /^showed/);
    for (const offer of Object.keys(config.trades)) {
      await act("trade", { player: alex, offer });
      clicks.pop()!(0);
      assert.match(await act("trade", { player: alex, offer }), /gave .* and got/);
    }
  });

  test("looking around in a room", async () => {
    await stage.tell(`fill -3 ${GROUND - 1} -3 3 ${GROUND + 3} 3 minecraft:stone hollow`);
    await stage.tell(`setblock 2 ${GROUND} 2 minecraft:chest{Items:[{Slot:0b,id:"minecraft:bread",count:7},{Slot:1b,id:"minecraft:bread",count:4}]}`);
    const look = async () => JSON.parse(await act("check_room", { player: alex, light: 4 }));
    const room = await look();
    assert.deepEqual([room.east_west, room.north_south, room.height, room.places_with_a_block], [5, 5, 3, 1]);
    await until("the room to be dark", async () => (await look()).air_darker_than_4 === 74);
    await stage.tell(`setblock -2 ${GROUND} -2 minecraft:torch`);
    await until("the torch to light the room", async () => (await look()).air_darker_than_4 === 0);
    const found = JSON.parse(await act("find_blocks", { player: alex, block: "minecraft:chest" }));
    assert.deepEqual([found.count, found.nearest], [1, [[2, GROUND, 2]]]);
    const near = JSON.parse(await act("count_nearby", { player: alex, items: ["minecraft:bread", "minecraft:arrow"] }));
    assert.deepEqual([near.chests_seen, near.in_chests], [1, { "minecraft:bread": 11, "minecraft:arrow": 0 }]);
  });

  test("a treasure hunt", async () => {
    const hunt = { player: alex, distance: "near", prize: [{ item: "minecraft:bread", count: 5 }, { item: "minecraft:golden_apple", count: 1 }], minutes: 5 };
    assert.match(await act("hide_treasure", hunt), /land: plains; it stands on: grass block/);
    assert.match(await act("treasure_clue", { player: alex }), /blocks to the/);
    await treasure.look();
    assert.ok(treasure.running, "nobody took anything, and still it counts as found");
    assert.match(await act("end_treasure_hunt"), /the treasure is gone/);
    const barrels = JSON.parse(await act("find_blocks", { player: alex, block: "minecraft:barrel" }));
    assert.equal(barrels.count, 0);
  });

  test("a race", async () => {
    const race = act("start_race", { track: "meadow", player: alex });
    await sleep(3500);
    for (let x = 0; x <= 17; x++) {
      await stage.tell(`tp @e[type=minecraft:mannequin,tag=${alex}] ${x}.5 ${GROUND} 0.5`);
      await sleep(150);
    }
    assert.match(await race, /1\. Alex_Test \d\.\d+ s \(the first track record\)/);
    assert.match(await act("race_records", { track: "meadow" }), /^1\. Alex_Test/);
    assert.equal(await count('@e[type=minecraft:text_display,tag=gm_race_meadow]'), 1);
    assert.match(await stage.tell("data get entity @e[type=minecraft:text_display,tag=gm_race_meadow,limit=1] text.text"), /Record: /);
    await act("stop_race");
    await stage.clear();
    assert.equal(await races.makeUp(alex, "short"), undefined);
  });

  test("a jump", async () => {
    await stage.tell(`setblock 0 ${GROUND + 19} 0 minecraft:stone`);
    await stage.tell(`tp @e[type=minecraft:mannequin,tag=${alex}] 0.5 ${GROUND + 20} 0.5`);
    await act("watch_jump", { player: alex, seconds: 15 });
    await sleep(500);
    await stage.tell(`setblock 0 ${GROUND + 19} 0 minecraft:air`);
    await until("the result of the jump", async () => told.length > 0, 20);
    assert.match(told.pop()!, /fell 20 blocks and survived/);
  });

  test("the example's events", async () => {
    const run = (event: string, numbers = {}, more = {}) => act("run_event", { event, player: alex, numbers, ...more });
    const seen = (what: string, selector: string, wanted: number) => until(what, async () => (await count(selector)) === wanted);

    let event = run("chicken_party", { chickens: 3 });
    await seen("three chickens", "@e[type=minecraft:chicken,tag=gm_party]", 3);
    assert.match(await event, /^ran chicken_party/);
    assert.equal(await count("@e[tag=gm_party]"), 0);

    event = run("zombie_drill", { zombies: 2 });
    await seen("two slow zombies", '@e[tag=gm_drill,nbt={attributes:[{id:"minecraft:movement_speed",base:0.15d}]}]', 2);
    assert.match(await event, /^ran zombie_drill/);

    event = run("fireworks", { rockets: 2 });
    await seen("two rockets with colours", '@e[type=minecraft:firework_rocket,nbt={FireworksItem:{components:{"minecraft:fireworks":{explosions:[{shape:"large_ball"}]}}}}]', 2);
    assert.match(await event, /^ran fireworks/);

    event = run("tiny_time");
    await until("a small player", async () => /0\.5$/.test(await stage.tell(`attribute @e[tag=${alex},limit=1] minecraft:scale get`)));
    assert.match(await event, /^ran tiny_time/);
    assert.match(await stage.tell(`attribute @e[tag=${alex},limit=1] minecraft:scale get`), /1\.0$/);

    assert.match(await run("soft_landing_boots"), /^ran soft_landing_boots/);
    assert.deepEqual(Object.keys(config.events).sort(), ["boss_fight", "chicken_party", "fireworks", "soft_landing_boots", "tiny_time", "zombie_drill"], "a new event needs a test here");
  });

  test("the example's boss fight, won", async () => {
    await act("fight_level", { player: alex, change: "harder" });
    await act("fight_level", { player: alex, change: "harder" });
    const fight = act("run_event", { event: "boss_fight", player: alex, choices: { name: "The Soggy Sock" } });
    await until("the boss and its guard", async () => (await count("@e[tag=gm_boss]")) === 2);
    const boss = "@e[tag=gm_main,limit=1]";
    assert.match(await stage.tell(`data get entity ${boss} Health`), /: 110\.0f$/);
    assert.match(await stage.tell(`data get entity ${boss} CustomName`), /: "The Soggy Sock"$/);
    assert.match(await stage.tell(`data get entity ${boss} equipment.head.id`), /leather_helmet/);
    await until("the health on the screen", async () => /\b110\b/.test(await stage.tell("bossbar get gm:boss value")));
    await stage.tell(`damage ${boss} 30`);
    await until("the health to go down", async () => /\b[78]\d\b/.test(await stage.tell("bossbar get gm:boss value")));
    await stage.tell("kill @e[tag=gm_boss]");
    assert.match(await fight, /stayed: 1; left: 0; .*a fitting prize/);
    assert.equal(await count("@e[tag=gm_ring]"), 0);
    assert.equal(await count("@e[type=minecraft:item]"), 0, "the boss dropped something");
  });

  test("the prize list in docs/configuration.md gives the amount it says", async () => {
    const modifier = /`(modifier:\[\{type:"minecraft:set_count",count:12\}\])`/.exec(read("../docs/configuration.md"))?.[1];
    assert.ok(modifier, "the docs no longer have this example");
    await stage.tell(`setblock 6 ${GROUND} 6 minecraft:barrel`);
    await stage.tell(`loot insert 6 ${GROUND} 6 loot {pools:[{rolls:1,entries:[{type:"minecraft:item",name:"minecraft:bread",${modifier}}]}]}`);
    assert.match(await stage.tell(`execute if items block 6 ${GROUND} 6 container.* minecraft:bread`), /count: 12$/i);
  });

  test("the words the gateway waits for in the log", async () => {
    const parsed = async (thread: string, key: string, ...values: string[]) => {
      const event = parseLine(`[12:00:00] [${thread}/INFO]: ${await stage.words(key, ...values)}`, new Set(PLAYERS));
      return event && `${event.type}: ${event.text}`;
    };
    assert.equal(await parsed("Async Chat Thread - #1", "chat.type.text", alex, "hello clucky"), "chat: hello clucky");
    assert.equal(await parsed("Server thread", "multiplayer.player.joined", alex), "join: joined the game");
    assert.equal(await parsed("Server thread", "multiplayer.player.left", alex), "leave: left the game");
    assert.equal(await parsed("Server thread", "death.attack.mob", alex, "Zombie"), "death: was slain by Zombie");
    assert.equal(await parsed("Server thread", "chat.type.advancement.task", alex, "[Stone Age]"), "advancement: made the advancement [Stone Age]");
  });

  test("the server knows which commands exist", async () => {
    const lines: string[] = [];
    const requirements = new Requirements(stage, { fight: { requires: ["bossbar"] }, plugin: { requires: ["no_such_command"] } }, (line) => lines.push(line));
    await requirements.check();
    assert.deepEqual([requirements.lacks("fight"), requirements.lacks("plugin")], [undefined, "no_such_command"], lines.join("\n"));
  });

  test("the server understood every command, and no action was left out", () => {
    // This one is refused on purpose, by a server without plugins.
    const refused = stage.refused.filter((text) => !text.startsWith("minecraft:help "));
    assert.deepEqual(refused, []);
    assert.deepEqual(Object.keys(actions).filter((name) => !did.has(name)), ["recent_deaths"]);
  });
});
