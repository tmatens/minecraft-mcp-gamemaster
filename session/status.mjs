// Tells the gateway when this session cannot play: no Claude login, an expired one, or no usage left.
// It sends one word from a fixed list. The gateway decides what the players are told.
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

async function main() {
  const { GAMEMASTER_URL, GAMEMASTER_TOKEN_FILE, CLAUDE_CONFIG_DIR, CLAUDE_CODE_OAUTH_TOKEN } = process.env;
  const headers = { authorization: `Bearer ${readFileSync(GAMEMASTER_TOKEN_FILE, "utf8").trim()}` };
  let told = "ok";
  let warned = 0;
  let started = Date.now();
  const look = async () => {
    let state = "ok";
    if (!CLAUDE_CODE_OAUTH_TOKEN) {
      let credentials;
      try {
        credentials = JSON.parse(readFileSync(`${CLAUDE_CONFIG_DIR}/.credentials.json`, "utf8"));
      } catch {}
      const login = loginState(credentials);
      // Somebody signed in again: a running session does not pick that up, so start it afresh.
      if (told.startsWith("login_") && login.state === "ok" && statSync(`${CLAUDE_CONFIG_DIR}/.credentials.json`).mtimeMs > started) {
        console.error("signed in again: restarting the session");
        started = Date.now();
        execFileSync("tmux", ["respawn-pane", "-k", "-t", "character"]);
        return;
      }
      state = login.state;
      if (login.hoursLeft < 72 && Date.now() - warned > 24 * HOUR) {
        warned = Date.now();
        console.error(`CHARACTER_LOGIN_EXPIRING sev=warn hours_left=${login.hoursLeft}: run "claude /login" in this container`);
      }
    }
    if (state === "ok") state = screenState(execFileSync("tmux", ["capture-pane", "-p", "-t", "character"], { encoding: "utf8" }));
    if (state === "ok" && told === "ok") return;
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
