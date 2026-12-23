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

config=$(node -e 'console.log(JSON.stringify({mcpServers: {gamemaster: {command: process.execPath, args: [process.argv[1]]}}}))' \
  "$root/dist/channel.js")

# Personal instruction files (CLAUDE.md) and saved notes are not settings, so the flags below
# do not cover them. Without these two lines they are loaded into a session that reads chat.
export CLAUDE_CODE_DISABLE_CLAUDE_MDS=1 CLAUDE_CODE_DISABLE_AUTO_MEMORY=1

# --tools ""            no shell, files or web
# --strict-mcp-config   no other MCP servers
# --setting-sources     no user settings, hooks or plugins
exec claude \
  --tools "" \
  --strict-mcp-config --mcp-config "$config" \
  --setting-sources project \
  --disable-slash-commands \
  --no-chrome \
  --allowedTools "mcp__gamemaster" \
  --append-system-prompt "$(cat -- "$persona")" \
  --dangerously-load-development-channels server:gamemaster
