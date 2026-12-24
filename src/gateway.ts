#!/usr/bin/env node
import { createActions, faceCommand, RateLimiter, settle, spoken } from "./actions.ts";
import { join } from "node:path";
import { Attendance, type Absence } from "./attendance.ts";
import { setTimeout as sleep } from "node:timers/promises";
import { loadConfig, readSecret, requireEnv } from "./config.ts";
import { Consent } from "./consent.ts";
import { DeathLog, parseDeathLocation } from "./deaths.ts";
import { EventBus, followFile, namesInEvents, parseLine, type ParsedEvent } from "./events.ts";
import { EventGate } from "./gate.ts";
import { auditLog } from "./log.ts";
import { JumpWatch } from "./jump.ts";
import { Menus } from "./menu.ts";
import { NotesStore } from "./notes.ts";
import { PlayerLevels } from "./levels.ts";
import { OwedCleanups } from "./owed.ts";
import { Races } from "./race.ts";
import { Rcon } from "./rcon.ts";
import { Requirements } from "./requires.ts";
import { Reminders } from "./reminders.ts";
import { TreasureHunt } from "./treasure.ts";
import { DIED, EventWatch } from "./watch.ts";
import { createGateway, type AuditEntry, type HeardEntry } from "./server.ts";

const config = loadConfig(requireEnv("GAMEMASTER_CONFIG"));
const rcon = new Rcon({
  host: process.env["RCON_HOST"] ?? "127.0.0.1",
  port: Number(process.env["RCON_PORT"] ?? 25575),
  password: readSecret(requireEnv("RCON_PASSWORD_FILE")),
});
const auditFile = process.env["GAMEMASTER_AUDIT_FILE"];
// Without a data folder the character has no notes, and death spots are forgotten when the gateway restarts.
const dataDir = process.env["GAMEMASTER_DATA_DIR"];
const notes = dataDir ? new NotesStore(join(dataDir, "notes.json")) : undefined;
const deaths = new DeathLog(dataDir ? join(dataDir, "deaths.json") : undefined);
const players = new Set(config.players);
const bus = new EventBus();
const record: (entry: AuditEntry | HeardEntry) => void = auditLog(auditFile);
const levels = new PlayerLevels(config.start_levels, dataDir ? join(dataDir, "levels.json") : undefined);
const owed = new OwedCleanups(dataDir ? join(dataDir, "owed.json") : undefined);
/** Pays the cleanups a player still owes from an event that could not finish. */
const settleOwed = async (player: string) => {
  // An old cleanup would take a running event's creatures with it, so it waits for its turn.
  while (watch.player) await sleep(1000);
  // Holding the watch keeps a new event from starting in the middle of this.
  watch.start(player);
  try {
    for (const debt of owed.for(player)) {
      const done = await settle(rcon, debt, owed).catch(() => false);
      console.error(`cleanup of ${debt.event} for ${player}: ${done ? "done" : "still owed"}`);
    }
  } finally {
    watch.stop();
  }
};
const gate = new EventGate(config.limits);

/** Everything that reaches the session goes through here: logged, and limited. */
const pass = (event: ParsedEvent) => {
  const heard = { time: new Date().toISOString(), heard: event.type, player: event.player, text: event.text };
  try {
    if (!gate.allows(event)) return record({ ...heard, dropped: true });
    record(heard);
  } catch (error) {
    // What cannot be written down is not passed on.
    return console.error("cannot write the audit log:", (error as Error).message);
  }
  bus.publish(event);
};
const reminders = new Reminders((text) => pass({ type: "reminder", player: "", text }), {
  path: dataDir ? join(dataDir, "reminders.json") : undefined,
  ready: () => bus.listeners > 0,
});

const watch = new EventWatch();
const announce = (player: string, text: string) => pass({ type: "result", player, text });
const treasure = new TreasureHunt(rcon, config.players, announce, dataDir ? join(dataDir, "treasure.json") : undefined);
treasure.watch();
const jumps = new JumpWatch(rcon, announce);
const races = new Races(rcon, config.tracks, dataDir ? join(dataDir, "races.json") : undefined);
const menus = new Menus(rcon, (player, text) => pass({ type: "choice", player, text }), config.quiet_menus);
menus.watch();
const consent = new Consent(menus, config);
const requirements = new Requirements(rcon, config.events);
/** Tells the owner early what is off. The game may still be starting, so it asks until there is an answer. */
const checkRequirements = (): void => {
  requirements.check().catch(() => setTimeout(checkRequirements, 15_000).unref());
};
checkRequirements();
const ownNames = namesInEvents(config.events);

const { name: characterName, colour, away_message: awayMessage, problem_messages: problemMessages } = config.character;
const body = config.character.body;
const turnLimit = new RateLimiter();
/** Lets the body in the world look at who is talking, when they are close. Only for show. */
const faceSpeaker = (player: string) => {
  if (!body || !turnLimit.take("turn", 2, 1000)) return;
  rcon.run(faceCommand(body, player)).catch(() => {});
};
const awayLimit = new RateLimiter();
/** Tells the players why nobody answers. At most once in five minutes, however often they call. */
const sayAway = (why: Absence) => {
  const words = why === "disconnected" || why === "silent" ? awayMessage : problemMessages[why];
  if (!words || !awayLimit.take(`away:${why}`, 1, 300_000)) return;
  const text = JSON.stringify([{ text: `<${characterName}> `, color: colour }, { text: spoken(words), color: "gray" }]);
  rcon.run(`tellraw @a ${text}`).catch((error: Error) => console.error("cannot say the away message:", error.message));
};
const anyoneOnline = async () => {
  const names = (await rcon.run("list")).split(":").slice(1).join(":").split(",");
  return names.some((name) => players.has(name.trim()));
};
const attendance = new Attendance(characterName, {
  connected: () => bus.listeners,
  anyoneOnline,
  onAbsent: (why) => {
    // One fixed line that a log monitor can alert on. It names no player.
    console.error(`CHARACTER_ABSENT sev=warn reason=${why}`);
    sayAway(why);
  },
  onBack: () => console.error("CHARACTER_BACK sev=info"),
});
const attendanceTimer = setInterval(() => {
  attendance.check().catch((error: Error) => console.error("cannot check attendance:", error.message));
}, 30_000);

const stopFollowing = followFile(
  requireEnv("MINECRAFT_LOG"),
  (line) => {
    const event = parseLine(line, players, ownNames);
    if (!event) return;
    if (event.type === "chat") {
      consent.note(event.player, event.text);
      faceSpeaker(event.player);
    }
    if (event.type === "chat" && attendance.heard(event.text) && attendance.absent) sayAway(attendance.absent);
    const gone = event.type === "death" ? DIED : event.type === "leave" ? "left the game" : undefined;
    if (gone) for (const one of [watch, jumps]) one.note(event.player, gone);
    if (event.type === "death") {
      // Ask the game where, right away: it only remembers the latest death.
      rcon
        .run(`data get entity ${event.player} LastDeathLocation`)
        .then((answer) => {
          const where = parseDeathLocation(answer);
          if (where) deaths.add(event.player, where);
        })
        .catch((error: Error) => console.error("cannot record a death:", error.message));
    }
    pass(event);
    // A moment after they arrive, so the player is really in the world.
    if (event.type === "join" && owed.for(event.player).length > 0) setTimeout(() => void settleOwed(event.player), 3000);
  },
  500,
  (error) => console.error("cannot read the game log:", error.message),
);

const server = createGateway({
  token: readSecret(requireEnv("GAMEMASTER_TOKEN_FILE"), 32),
  actions: createActions(config, rcon, { notes, deaths, reminders, owed, levels, watch, treasure, jumps, races, menus, consent, requirements, announce }),
  bus,
  beforeList: () => requirements.check(),
  onConnect: () => attendance.arrived(),
  status: async (askPlaying) => ({
    absent: attendance.absent ?? null,
    ...(askPlaying ? { playing: await anyoneOnline() } : {}),
  }),
  onStatus: (problem) => {
    attendance.report(problem);
    if (problem) attendance.check().catch((error: Error) => console.error("cannot check attendance:", error.message));
  },
  audit: (entry) => {
    attendance.acted();
    record(entry);
  },
});

const host = process.env["GAMEMASTER_HOST"] ?? "127.0.0.1";
const port = Number(process.env["GAMEMASTER_PORT"] ?? 8765);
server.listen(port, host, () => console.error(`gateway listening on ${host}:${port}`));
// After a restart, pay what is owed for anybody who is already playing.
setTimeout(() => owed.players().forEach((player) => void settleOwed(player)), 5000).unref();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    // A running event stops, cleans up and says so; Docker allows ten seconds.
    watch.interrupt("was cut off by a restart of the gateway");
    for (let waited = 0; watch.player && waited < 7000; waited += 100) await sleep(100);
    await sleep(100);
    clearInterval(attendanceTimer);
    stopFollowing();
    reminders.close();
    treasure.close();
    jumps.close();
    menus.close();
    rcon.close();
    server.close();
    server.closeAllConnections();
  });
}
