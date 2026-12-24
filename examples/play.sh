#!/bin/sh
# Start a Claude Code session that can only use the gamemaster tools.
#
# Usage: GAMEMASTER_URL=http://127.0.0.1:8765 GAMEMASTER_TOKEN_FILE=/path/to/token \
#          examples/play.sh [persona-file]
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
persona=$(realpath -- "${1:-$root/examples/persona.md}")
: "${GAMEMASTER_URL:?set GAMEMASTER_URL}"
: "${GAMEMASTER_TOKEN_FILE:?set GAMEMASTER_TOKEN_FILE}"
GAMEMASTER_TOKEN_FILE=$(realpath -- "$GAMEMASTER_TOKEN_FILE")
export GAMEMASTER_URL GAMEMASTER_TOKEN_FILE

# An empty folder of its own: no project files, notes or settings to pick up.
workdir=${XDG_STATE_HOME:-$HOME/.local/state}/gamemaster
mkdir -p "$workdir"
cd "$workdir"

# The channel is given the values it needs and nothing else from this shell.
config=$(node -e 'console.log(JSON.stringify({mcpServers: {gamemaster: {command: process.execPath, args: [process.argv[1]],
  env: {GAMEMASTER_URL: process.env.GAMEMASTER_URL, GAMEMASTER_TOKEN_FILE: process.env.GAMEMASTER_TOKEN_FILE,
    GAMEMASTER_READY_FILE: process.env.GAMEMASTER_READY_FILE ?? ""}}}}))' \
  "$root/dist/channel.js")

# The folder is read for project settings, so it must hold none: a settings file there could add hooks.
if [ -e "$workdir/.claude" ] || [ -e "$workdir/.mcp.json" ]; then
  echo "refusing to start: $workdir must not contain .claude or .mcp.json" >&2
  exit 1
fi

# Personal instruction files (CLAUDE.md) and saved notes are not settings, so the flags below
# do not cover them. Without these two lines they are loaded into a session that reads chat.
export CLAUDE_CODE_DISABLE_CLAUDE_MDS=1 CLAUDE_CODE_DISABLE_AUTO_MEMORY=1
# Connectors of the signed-in account (mail, files and so on) are not MCP config files either.
# To check, ask the session to list every tool it has.
export ENABLE_CLAUDEAI_MCP_SERVERS=false CLAUDE_CODE_MCP_ALLOWLIST_ENV=1
# Claude Code cuts a tool description after 4096 characters. A long list of events is longer than that,
# and the character would guess at the settings of the events behind the cut.
export CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH="${CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH:-16000}"

# Optional: follow the session, and type in it, from the Claude app or claude.ai/code. The value is
# the name it gets there. It needs a normal login (claude /login), not a token from setup-token.
if [ -n "${REMOTE_CONTROL:-}" ]; then
  set -- --remote-control "$REMOTE_CONTROL"
else
  set --
fi

# --tools ""            no shell, files or web
# --strict-mcp-config   no other MCP servers
# --setting-sources     no user settings, hooks or plugins
exec claude "$@" \
  --tools "" \
  --strict-mcp-config --mcp-config "$config" \
  --setting-sources project \
  --disable-slash-commands \
  --no-chrome \
  --allowedTools "mcp__gamemaster__*" \
  --append-system-prompt "$(cat -- "$persona")" \
  --dangerously-load-development-channels server:gamemaster
