import { readFileSync } from "node:fs";

/** Paper has to have had a stable build for this Minecraft version for so long. Until then the check fails. */
const DAYS = 7;

const compose = readFileSync(new URL("../examples/compose.yml", import.meta.url), "utf8");
const version = /^ +VERSION: "([^"]+)"/m.exec(compose)?.[1];
if (!version) throw new Error("there is no VERSION in examples/compose.yml");

const answer = await fetch(`https://fill.papermc.io/v3/projects/paper/versions/${version}/builds`, {
  headers: { "User-Agent": "minecraft-mcp-gamemaster-ci" },
  signal: AbortSignal.timeout(30_000),
});
if (!answer.ok) throw new Error(`Paper answered ${answer.status} for Minecraft ${version}`);
const builds = (await answer.json()) as { channel: string; time: string }[];
const first = Math.min(...builds.filter(({ channel }) => channel === "STABLE").map(({ time }) => Date.parse(time)));
const age = (Date.now() - first) / 86_400_000;
if (!(age >= DAYS)) {
  console.error(
    first === Infinity
      ? `Paper has no stable build for Minecraft ${version} yet. Wait, then run this check again.`
      : `Paper's first stable build for Minecraft ${version} is ${age.toFixed(1)} days old. Run this check again when it is ${DAYS} days old.`,
  );
  process.exit(1);
}
console.log(`Paper has had a stable build for Minecraft ${version} for ${Math.floor(age)} days.`);
