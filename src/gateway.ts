#!/usr/bin/env node
import { appendFileSync } from "node:fs";
import { createActions } from "./actions.ts";
import { loadConfig, readSecret, requireEnv } from "./config.ts";
import { EventBus, followFile, parseLine } from "./events.ts";
import { Rcon } from "./rcon.ts";
import { createGateway } from "./server.ts";

const config = loadConfig(requireEnv("GAMEMASTER_CONFIG"));
const rcon = new Rcon({
  host: process.env["RCON_HOST"] ?? "127.0.0.1",
  port: Number(process.env["RCON_PORT"] ?? 25575),
  password: readSecret(requireEnv("RCON_PASSWORD_FILE")),
});
const auditFile = process.env["GAMEMASTER_AUDIT_FILE"];
const players = new Set(config.players);
const bus = new EventBus();

const stopFollowing = followFile(
  requireEnv("MINECRAFT_LOG"),
  (line) => {
    const event = parseLine(line, players);
    if (event) bus.publish(event);
  },
  500,
  (error) => console.error("cannot read the game log:", error.message),
);

const server = createGateway({
  token: readSecret(requireEnv("GAMEMASTER_TOKEN_FILE"), 32),
  actions: createActions(config, rcon),
  bus,
  audit(entry) {
    const line = JSON.stringify(entry);
    if (auditFile) appendFileSync(auditFile, `${line}\n`, { mode: 0o600 });
    else console.log(line);
  },
});

const host = process.env["GAMEMASTER_HOST"] ?? "127.0.0.1";
const port = Number(process.env["GAMEMASTER_PORT"] ?? 8765);
server.listen(port, host, () => console.error(`gateway listening on ${host}:${port}`));

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    stopFollowing();
    rcon.close();
    server.close();
    server.closeAllConnections();
  });
}
