import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createActions } from "../src/actions.ts";
import { parseConfig } from "../src/config.ts";
import { EventBus } from "../src/events.ts";
import { JumpWatch } from "../src/jump.ts";
import { Menus } from "../src/menu.ts";
import { NotesStore } from "../src/notes.ts";
import { Races } from "../src/race.ts";
import { Reminders } from "../src/reminders.ts";
import { createGateway } from "../src/server.ts";
import { TreasureHunt } from "../src/treasure.ts";

const HINTS = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"] as const;
const file = (path: string) => fileURLToPath(new URL(path, import.meta.url));

test("a client sees all four hints, as true or false, on every tool there is", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "annotations-"));
  t.after(() => rmSync(folder, { recursive: true }));
  const game = { run: async () => "" };
  const nobody = () => {};
  // The example turns on what the config can. The rest needs what only the gateway passes in.
  const config = parseConfig(JSON.parse(readFileSync(file("../examples/config.json"), "utf8")));
  const actions = createActions(config, game, {
    notes: new NotesStore(join(folder, "notes.json")),
    reminders: new Reminders(nobody),
    treasure: new TreasureHunt(game, config.players, nobody),
    jumps: new JumpWatch(game, nobody),
    races: new Races(game, config.tracks),
    menus: new Menus(game, nobody),
  });
  // An action that this setup leaves out would go unchecked.
  const optional = [...readFileSync(file("../src/actions.ts"), "utf8").matchAll(/^ *actions\["([a-z_]+)"\] = /gm)].map((found) => found[1]!);
  assert.ok(optional.length > 0);
  assert.deepEqual(optional.filter((name) => !Object.hasOwn(actions, name)), []);

  const token = "t".repeat(40);
  const tokenFile = join(folder, "token");
  writeFileSync(tokenFile, token);
  const server = createGateway({ token, actions, bus: new EventBus(), audit: nobody });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  // Through the channel, so this is what a client is really told.
  const client = new Client({ name: "test", version: "1" });
  t.after(async () => {
    await client.close();
    server.close();
    server.closeAllConnections();
  });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [file("../src/channel.ts")],
      env: { GAMEMASTER_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, GAMEMASTER_TOKEN_FILE: tokenFile },
    }),
  );
  const { tools } = await client.listTools();

  assert.deepEqual(tools.map(({ name }) => name).sort(), Object.keys(actions).sort());
  const wrong = tools.flatMap(({ name, annotations }) =>
    HINTS.filter((hint) => typeof annotations?.[hint] !== "boolean").map((hint) => `${name}: ${hint} is ${annotations?.[hint]}`),
  );
  assert.deepEqual(wrong, []);
});
