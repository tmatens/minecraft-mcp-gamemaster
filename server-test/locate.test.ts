import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { gunzipSync, inflateSync } from "node:zlib";
import { Rcon } from "../src/rcon.ts";

// Experiment, not for merging: does `locate` leave anything behind in the world files?
// Before each snapshot the server saves and stops, so nothing is left only in memory.

const NAME = "server-test-minecraft-1";
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", maxBuffer: 1 << 26 }).trim();
const password = readFileSync(new URL("../examples/secrets/rcon_password", import.meta.url), "utf8").trim();
let rcon = new Rcon({ host: "127.0.0.1", port: 25575, password, timeoutMs: 100_000 });

type Snapshot = { files: Map<string, string>; chunks: Map<string, string> };

function status(data: Buffer, at: number): string {
  const type = data[at + 4]!;
  const packed = data.subarray(at + 5, at + 4 + data.readUInt32BE(at));
  if (type > 3) return `compression ${type}`;
  const nbt = type === 1 ? gunzipSync(packed) : type === 2 ? inflateSync(packed) : packed;
  const key = nbt.indexOf(Buffer.from("\x08\x00\x06Status", "latin1"));
  return key < 0 ? "no status" : nbt.toString("utf8", key + 11, key + 11 + nbt.readUInt16BE(key + 9));
}

function read(root: string): Snapshot {
  const files = new Map<string, string>();
  const chunks = new Map<string, string>();
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const name = relative(root, path);
    const data = readFileSync(path);
    files.set(name, createHash("sha256").update(data).digest("hex"));
    const region = /(?:^|\/)region\/r\.(-?\d+)\.(-?\d+)\.mca$/.exec(name);
    if (!region || data.length < 8192) continue;
    for (let i = 0; i < 1024; i++) {
      const sector = data.readUInt32BE(i * 4) >>> 8;
      if (!sector) continue;
      const x = Number(region[1]) * 32 + (i % 32);
      const z = Number(region[2]) * 32 + (i >> 5);
      chunks.set(`${name} ${x},${z}`, status(data, sector * 4096));
    }
  }
  return { files, chunks };
}

async function snapshot(): Promise<Snapshot> {
  console.log(await rcon.run("save-all flush"));
  rcon.close();
  docker("stop", "-t", "60", NAME);
  const into = mkdtempSync(join(tmpdir(), "world-"));
  docker("cp", `${NAME}:/data/world`, into);
  const result = read(into);
  docker("start", NAME);
  for (let i = 0; docker("inspect", "--format", "{{.State.Health.Status}}", NAME) !== "healthy"; i++) {
    assert.ok(i < 120, "the server did not come back");
    await sleep(1000);
  }
  rcon = new Rcon({ host: "127.0.0.1", port: 25575, password, timeoutMs: 100_000 });
  return result;
}

function compare(what: string, before: Snapshot, after: Snapshot): number {
  const added = [...after.chunks].filter(([key]) => !before.chunks.has(key));
  const moved = [...after.chunks].filter(([key, now]) => before.chunks.has(key) && before.chunks.get(key) !== now);
  const byStatus: Record<string, number> = {};
  for (const [, now] of added) byStatus[now] = (byStatus[now] ?? 0) + 1;
  const changed = [...after.files].filter(([name, hash]) => before.files.get(name) !== hash).map(([name]) => (before.files.has(name) ? name : `${name} (new)`));
  console.log(`RESULT ${what}: ${added.length} new chunks ${JSON.stringify(byStatus)}, ${moved.length} with another status, ${before.chunks.size} -> ${after.chunks.size} chunks`);
  console.log(`  examples: ${added.slice(0, 6).map(([key]) => key).join(" | ")}`);
  console.log(`  files changed: ${changed.length}: ${changed.slice(0, 40).join(", ")}`);
  return added.length;
}

const BIOMES = ["minecraft:desert", "minecraft:mushroom_fields", "minecraft:cherry_grove"];
const STRUCTURES = ["#minecraft:village", "minecraft:stronghold", "minecraft:ancient_city", "minecraft:trial_chambers", "minecraft:monument"];

async function locate(kind: string, list: string[], from: number): Promise<string[]> {
  const answers: string[] = [];
  for (const [index, what] of list.entries()) {
    const started = Date.now();
    // Far from everything that is loaded, and each search in its own part of the world.
    const answer = (await rcon.run(`execute positioned ${from + index * 20_000} 64 ${from} run locate ${kind} ${what}`)).trim();
    console.log(`  ${kind} ${what} (${Date.now() - started} ms): ${answer}`);
    answers.push(answer);
  }
  await sleep(15_000);
  return answers;
}

test("what locate leaves in the world files", { timeout: 780_000 }, async () => {
  const start = await snapshot();
  await sleep(15_000);
  const idle = await snapshot();
  compare("control, nothing asked", start, idle);

  await locate("biome", BIOMES, 100_000);
  const biomes = await snapshot();
  compare("locate biome", idle, biomes);

  const first = await locate("structure", STRUCTURES, 300_000);
  const structures = await snapshot();
  compare("locate structure", biomes, structures);

  const second = await locate("structure", STRUCTURES, 300_000);
  const again = await snapshot();
  compare("the same locate structure again", structures, again);
  console.log(`RESULT same answers the second time: ${JSON.stringify(first.map((a) => a.replace(/\s*\(.*/, ""))) === JSON.stringify(second.map((a) => a.replace(/\s*\(.*/, "")))}`);

  console.log(await rcon.run("forceload add 600000 600000"));
  await sleep(15_000);
  const loaded = await snapshot();
  // If this finds nothing, the measurement is broken and the other results mean nothing.
  assert.ok(compare("control, one chunk really loaded", again, loaded) > 0);
  rcon.close();
});
