// Tells the gateway when this session cannot play: no Claude login, an expired one, or no usage left.
// It sends one word from a fixed list. The gateway decides what the players are told.
// It also starts the session again when the gateway says nobody answers, and once a night.
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";

const HOUR = 3_600_000;

/** What the stored login says about itself. Times only; the tokens are never used or printed. */
export function loginState(credentials, now = Date.now()) {
  const login = credentials?.claudeAiOauth;
  if (!login) return { state: "login_missing" };
  const ends = login.refreshToken ? login.refreshTokenExpiresAt : login.expiresAt;
  if (ends && ends <= now) return { state: "login_expired" };
  return { state: "ok", hoursLeft: ends ? Math.floor((ends - now) / HOUR) : undefined };
}

/**
 * What the screen says. Only the last thing Claude Code printed counts, so an old error does not
 * linger, and lines with a player's words or the owner's typing are skipped: they prove nothing.
 */
export function screenState(screen) {
  const lines = screen.split("\n").map((line) => line.trim());
  const last = lines.filter((line) => /^[⎿∷●⏺]/u.test(line)).at(-1) ?? "";
  if (/^\S\s+(?:Not logged in|Please run \/login|.*API Error: 401\b)/u.test(last)) return "login_expired";
  if (/^\S\s+(?:You've hit your|You've reached your|Claude usage limit reached)/u.test(last)) return "usage_limit";
  return "ok";
}

const MINUTE = 60_000;
const MOST_RESTARTS = 3; // in an hour; more than that will not help

/**
 * Whether to start the session again, and why. "stuck" means it was tried often enough.
 * A login has to be renewed every few hours, and a session that is stopped while it does that can
 * lose it. So a restart waits out the minutes around that moment.
 */
export function restartReason({ absent, playing, hour, nightly, now, started, restarts, tokenEnds }) {
  if (tokenEnds && Math.abs(tokenEnds - now) < 5 * MINUTE) return undefined;
  if (absent === "silent" || absent === "disconnected") {
    if (now - started < 3 * MINUTE) return undefined;
    return restarts.filter((time) => now - time < HOUR).length < MOST_RESTARTS ? absent : "stuck";
  }
  // Two hours, so that it happens once and not all through the hour.
  if (hour === nightly && playing === false && now - started > 2 * HOUR) return "nightly";
  return undefined;
}

async function main() {
  const { GAMEMASTER_URL, GAMEMASTER_TOKEN_FILE, CLAUDE_CONFIG_DIR, CLAUDE_CODE_OAUTH_TOKEN, RESTART_HOUR } = process.env;
  const nightly = /^([01]?\d|2[0-3])$/.test(RESTART_HOUR ?? "") ? Number(RESTART_HOUR) : undefined;
  const headers = { authorization: `Bearer ${readFileSync(GAMEMASTER_TOKEN_FILE, "utf8").trim()}` };
  let told = "ok";
  let warned = 0;
  let started = Date.now();
  let restarts = [];
  let gaveUp = 0;
  const restart = () => {
    started = Date.now();
    execFileSync("tmux", ["respawn-pane", "-k", "-t", "character"]);
  };
  const keepRunning = async (tokenEnds) => {
    const hour = new Date().getHours();
    const url = new URL(hour === nightly ? "/v1/status?playing" : "/v1/status", GAMEMASTER_URL);
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
    if (!response.ok) return; // an older gateway, or a game server that is restarting
    const { absent, playing } = await response.json();
    const now = Date.now();
    const reason = restartReason({ absent, playing, hour, nightly, now, started, restarts, tokenEnds });
    if (reason === "stuck") {
      if (now - gaveUp < HOUR) return;
      gaveUp = now;
      console.error("CHARACTER_STUCK sev=crit: starting the session again did not help");
    } else if (reason) {
      if (reason !== "nightly") restarts = [...restarts.filter((time) => now - time < HOUR), now];
      console.error(`CHARACTER_RESTARTED sev=info reason=${reason}`);
      restart();
    }
  };
  const look = async () => {
    let state = "ok";
    let tokenEnds;
    if (!CLAUDE_CODE_OAUTH_TOKEN) {
      let credentials;
      try {
        credentials = JSON.parse(readFileSync(`${CLAUDE_CONFIG_DIR}/.credentials.json`, "utf8"));
      } catch {}
      const login = loginState(credentials);
      tokenEnds = credentials?.claudeAiOauth?.expiresAt;
      // Somebody signed in again: a running session does not pick that up, so start it afresh.
      if (told.startsWith("login_") && login.state === "ok" && statSync(`${CLAUDE_CONFIG_DIR}/.credentials.json`).mtimeMs > started) {
        console.error("signed in again: restarting the session");
        restart();
        return;
      }
      state = login.state;
      if (login.hoursLeft < 72 && Date.now() - warned > 24 * HOUR) {
        warned = Date.now();
        console.error(`CHARACTER_LOGIN_EXPIRING sev=warn hours_left=${login.hoursLeft}: run "claude /login" in this container`);
      }
    }
    if (state === "ok") state = screenState(execFileSync("tmux", ["capture-pane", "-p", "-t", "character"], { encoding: "utf8" }));
    // A login or a usage limit is not cured by starting again.
    if (state === "ok" && told === "ok") return keepRunning(tokenEnds);
    if (state !== told) console.error(`session state: ${state}`);
    // Said again while it lasts, because the gateway may have been restarted in between.
    const body = JSON.stringify({ state });
    const response = await fetch(new URL("/v1/status", GAMEMASTER_URL), { method: "POST", headers, body, signal: AbortSignal.timeout(5000) });
    if (response.ok) told = state;
  };
  for (;;) {
    await look().catch((error) => console.error("cannot report the session's state:", error.message));
    await new Promise((resolve) => setTimeout(resolve, 20_000));
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
