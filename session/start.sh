#!/bin/sh
# Runs the character's session inside tmux, and starts it again when it ends.
#   look and type:  docker compose ... exec session tmux attach -t character   (leave with Ctrl+B, then D)
set -eu
persona=${PERSONA_FILE:-/persona/persona.md}

# A token from "claude setup-token", if there is one. Otherwise the login stored in the volume is used.
if [ -s "${CLAUDE_TOKEN_FILE:-/nonexistent}" ]; then
  CLAUDE_CODE_OAUTH_TOKEN=$(cat "$CLAUDE_TOKEN_FILE")
  export CLAUDE_CODE_OAUTH_TOKEN
  if [ -n "${REMOTE_CONTROL:-}" ]; then
    echo "REMOTE_CONTROL needs a normal login: empty the claude_token file and run \"claude /login\" in this container"
  fi
elif [ ! -s "$CLAUDE_CONFIG_DIR/.credentials.json" ]; then
  echo "no Claude login yet: run  docker compose ... exec -it session claude /login"
fi

# Answers the first-start questions (colours, and trust in the two folders used here:
# the empty one the session runs in, and /app, where "claude /login" starts).
node -e '
  const fs = require("fs"), file = process.argv[1] + "/.claude.json";
  let state = {};
  try { state = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
  state.hasCompletedOnboarding = true;
  state.projects ??= {};
  for (const folder of process.argv.slice(2)) state.projects[folder] = { ...state.projects[folder], hasTrustDialogAccepted: true };
  fs.writeFileSync(file, JSON.stringify(state), { mode: 0o600 });
' "$CLAUDE_CONFIG_DIR" "$HOME/.local/state/gamemaster" /app

# "fresh": a session was started and has not been told anything. "ready": it has its tools.
GAMEMASTER_READY_FILE=$HOME/ready
export GAMEMASTER_READY_FILE
tmux new-session -d -s character -x 160 -y 50 \
  "while true; do rm -f ~/ready; touch ~/fresh; /app/examples/play.sh '$persona'; echo; echo 'The session ended. It starts again in 30 seconds.'; sleep 30; done"

node /app/session/status.mjs &

stop() { tmux kill-server 2>/dev/null || true; exit 0; }
trap stop TERM INT

# Claude Code asks at every start whether a channel that is not on its approved list may be loaded.
# This one is baked into the image, so the answer is yes.
while tmux has-session -t character 2>/dev/null; do
  screen=$(tmux capture-pane -p -t character)
  case $screen in
    *"I am using this for local development"*[Ee]"nter to confirm"*) tmux send-keys -t character Enter ;;
  esac
  # What START_PROMPT says, typed as the owner would. Not before the tools are there: a session that
  # is told to read its notes without them concludes that it has none.
  if [ -n "${START_PROMPT:-}" ] && [ -e "$HOME/fresh" ] && [ -e "$GAMEMASTER_READY_FILE" ]; then
    rm -f "$HOME/fresh"
    sleep 4
    tmux send-keys -t character -l "$START_PROMPT"
    sleep 1
    tmux send-keys -t character Enter
  fi
  sleep 2 & wait $!
done
