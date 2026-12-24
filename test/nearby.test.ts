import assert from "node:assert/strict";
import { test } from "node:test";
import { ActionError, createActions } from "../src/actions.ts";
import { parseConfig } from "../src/config.ts";
import { Consent } from "../src/consent.ts";

/** A world of named blocks that answers the questions the gateway asks, like the real game does. */
class World {
  commands: string[] = [];
  blocks = new Map<string, string>();
  chests = new Map<string, Record<string, number>>();
  pockets: Record<string, number> = {};
  dark = new Set<string>();
  solid = false;
  refuse = "";

  run = async (text: string): Promise<string> => {
    this.commands.push(text);
    if (Buffer.byteLength(text) > 1446) throw new Error("command is too long");
    if (text === "list") return "There are 1 of a max of 20 players online: Alex_Test";
    if (text.endsWith(" Dimension")) return 'Alex_Test has the following entity data: "minecraft:overworld"';
    if (text.endsWith(" Pos")) return "Alex_Test has the following entity data: [10.5d, 64.0d, -3.5d]";
    const clear = /^clear Alex_Test (\S+) (\d+)$/.exec(text);
    if (clear) {
      const has = this.pockets[clear[1]!] ?? 0;
      if (has === 0) return "No items were found on player Alex_Test";
      if (clear[2] === "0") return `Found ${has} matching item(s) on player Alex_Test`;
      const taken = Math.min(has, Number(clear[2]));
      this.pockets[clear[1]!] = has - taken;
      return `Removed ${taken} item(s) from player Alex_Test`;
    }
    const give = /^give Alex_Test (\S+) (\d+)$/.exec(text);
    if (give) {
      if (give[1] === this.refuse) return "Unknown item 'x' ...<--[HERE]";
      this.pockets[give[1]!] = (this.pockets[give[1]!] ?? 0) + Number(give[2]);
      return `Gave ${give[2]}`;
    }
    const start = /^execute in minecraft:overworld positioned (-?\d+) (-?\d+) (-?\d+)/.exec(text);
    assert.ok(start, text);
    const key = (x: string, y: string, z: string) => [x, y, z].map((part, index) => Number(start[index + 1]) + Number(part.replace("~", ""))).join(" ");
    const items = /if items block (\S+) (\S+) (\S+) container\.\* (\S+)$/.exec(text);
    if (items) {
      const count = this.chests.get(key(items[1]!, items[2]!, items[3]!))?.[items[4]!] ?? 0;
      return count > 0 ? `Test passed. Count: ${count}` : "Test failed";
    }
    const is = (spot: string, wanted: string) => {
      const block = this.blocks.get(spot) ?? "air";
      if (wanted === "#minecraft:guarded_by_piglins") return this.chests.has(spot);
      return wanted === (block === "air" ? "#minecraft:air" : `minecraft:${block}`);
    };
    const open = /if predicate .*offsetX:(-?\d+),offsetY:(-?\d+),offsetZ:(-?\d+).*blocks:\[(.*)\]/.exec(text);
    if (open) return open[4]!.includes(`"minecraft:${this.blocks.get(key(open[1]!, open[2]!, open[3]!)) ?? "air"}"`) ? "Test passed" : "Test failed";
    const none = [...text.matchAll(/ unless block (\S+) (\S+) (\S+) (\S+)/g)].every((ask) => !is(key(ask[1]!, ask[2]!, ask[3]!), ask[4]!));
    const lit = [...text.matchAll(/offsetX:(-?\d+),offsetY:(-?\d+),offsetZ:(-?\d+),predicate:\{light/g)].every((ask) => !this.dark.has(key(ask[1]!, ask[2]!, ask[3]!)));
    // Like the real game: silence when it was not the last part that failed.
    return none && lit ? "Test passed" : text.split(" unless ").length > 2 ? "" : "Test failed";
  };
}

const settings = { character: { name: "Clucky" }, players: ["Alex_Test"] };
const lapis = { takes: { item: "minecraft:iron_ingot", count: 16 }, gives: { item: "minecraft:lapis_lazuli", count: 8 } };
const refused = (pattern: RegExp) => (error: unknown) => error instanceof ActionError && pattern.test(error.message);

test("looking around and trading exist only when the owner turned them on", () => {
  const names = Object.keys(createActions(parseConfig(settings), new World()));
  for (const name of ["count_nearby", "find_blocks", "check_room", "trade"]) assert.ok(!names.includes(name));
});

test("items are counted in the pockets and in the chests nearby, not further away", async () => {
  const world = new World();
  world.pockets = { "minecraft:leather": 3 };
  world.chests.set("12 64 -4", { "minecraft:leather": 40 });
  world.chests.set("13 64 -4", { "minecraft:leather": 2, "minecraft:paper": 9 });
  world.chests.set("5 61 1", {});
  world.chests.set("16 64 -4", { "minecraft:leather": 999 });
  const actions = createActions(parseConfig({ ...settings, look_nearby: true }), world);
  const answer = JSON.parse(await actions["count_nearby"]!.run({ player: "Alex_Test", items: ["minecraft:leather", "minecraft:paper"] }));
  assert.deepEqual(answer, { player: "Alex_Test", carried: { "minecraft:leather": 3, "minecraft:paper": 0 }, chests_seen: 3, in_chests: { "minecraft:leather": 42, "minecraft:paper": 9 } });
  assert.ok(world.commands.length < 90, `${world.commands.length} commands`);
  assert.ok(!world.commands.some((text) => /^(?:give|setblock|fill)|^clear .* [1-9]/.test(text)));
});

test("blocks are found with their places, the nearest first, and looks are limited", async () => {
  const world = new World();
  for (const spot of ["10 64 -5", "11 65 -8", "10 68 -4", "10 69 -4"]) world.blocks.set(spot, "bookshelf");
  const actions = createActions(parseConfig({ ...settings, look_nearby: true, limits: { looks_per_player_per_hour: 1 } }), world);
  const find = () => actions["find_blocks"]!.run({ player: "Alex_Test", block: "minecraft:bookshelf" });
  assert.deepEqual(JSON.parse(await find()), { block: "minecraft:bookshelf", count: 3, nearest: [[10, 64, -5], [10, 68, -4], [11, 65, -8]] });
  await assert.rejects(find(), refused(/enough looking/));
  assert.ok(!actions["find_blocks"]!.input.safeParse({ player: "Alex_Test", block: "minecraft:stone run op x" }).success);
});

test("a room is measured from wall to wall, and its dark places are found", async () => {
  const world = new World();
  const inside = (x: number, y: number, z: number) => x >= 6 && x <= 14 && y >= 64 && y <= 66 && z >= -8 && z <= 0;
  for (let x = 5; x <= 15; x++) for (let y = 63; y <= 67; y++) for (let z = -9; z <= 1; z++) if (!inside(x, y, z)) world.blocks.set(`${x} ${y} ${z}`, "stone");
  world.blocks.set("11 64 -4", "torch");
  world.dark.add("6 64 -8").add("14 66 0");
  const actions = createActions(parseConfig({ ...settings, look_nearby: true }), world);
  const check = () => actions["check_room"]!.run({ player: "Alex_Test", light: 12 });
  const room = JSON.parse(await check());
  assert.deepEqual([room.east_west, room.north_south, room.height], [9, 9, 3]);
  assert.deepEqual(room.corners, [[6, 64, -8], [14, 66, 0]]);
  assert.equal(room.places_with_a_block, 1);
  assert.equal(room.air_darker_than_12, 2);
  world.blocks.clear();
  await assert.rejects(check(), refused(/no wall/));
});

test("a trade needs a yes, takes the price once, and gives it back when it goes wrong", async () => {
  const world = new World();
  let click = (_: number) => "";
  const questions: string[] = [];
  const consent = new Consent({
    show: async (_player, _title, question, _options, picked) => {
      questions.push(question);
      click = picked!;
      return true;
    },
  });
  const actions = createActions(parseConfig({ ...settings, trades: { lapis } }), world, { consent });
  const trade = () => actions["trade"]!.run({ player: "Alex_Test", offer: "lapis" });
  world.pockets = { "minecraft:iron_ingot": 15 };
  await assert.rejects(trade(), refused(/carries 15 and needs 16 iron ingot/));
  world.pockets = { "minecraft:iron_ingot": 40 };
  assert.match(await trade(), /waiting for a yes/);
  assert.deepEqual(questions, ["Give 16 iron ingot and get 8 lapis lazuli?"]);
  assert.deepEqual(world.pockets, { "minecraft:iron_ingot": 40 });
  click(0);
  assert.match(await trade(), /gave 16 iron ingot and got 8 lapis lazuli/);
  assert.deepEqual(world.pockets, { "minecraft:iron_ingot": 24, "minecraft:lapis_lazuli": 8 });
  // One yes is one trade.
  assert.match(await trade(), /waiting for a yes/);
  click(0);
  world.refuse = "minecraft:lapis_lazuli";
  await assert.rejects(trade(), refused(/everything back/));
  assert.deepEqual(world.pockets, { "minecraft:iron_ingot": 24, "minecraft:lapis_lazuli": 8 });
});
