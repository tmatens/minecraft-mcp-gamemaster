# Security

## What this design assumes

- Anything typed in game chat may be hostile, including text that tries to instruct the model.
- Player names prove nothing on a server that runs without account checks.
- The model may be fooled. A fooled model must not be able to do lasting harm.

## What enforces it

| Risk | Control |
|---|---|
| Chat talks Claude into a server command | No action takes a command. Every input is checked against a fixed list or a strict type |
| Chat pretends to be a join, a death, another player or a system message | Events are read from the log with their source thread. Angle brackets and control characters are replaced |
| A stranger joins and talks to Claude | Players who are not in the config are dropped before Claude sees them |
| Too many gifts, heals, moves or messages | Limits in the gateway, not in the prompt |
| A player gets a false "the owner allows it" written into the notes | Notes cannot widen anything: every limit above applies whatever a note says. Notes are capped at 50 of 300 characters, cleaned like chat, and each change is in the audit log |
| An unlisted player joins and leaves repeatedly to keep the model busy | The notice carries no name and is limited to two a minute |
| Claude reaches your files, shell or other tools | `examples/play.sh` starts a session that has none, and that does not load your personal instruction files or saved notes |
| The RCON password leaks to the model | Only the gateway reads it, from a file |
| Something else calls the gateway | A token is required, browser requests are refused, and it listens on localhost unless you change that |
| You need to know what happened | Each action request that passes the token check is written to the audit log, including refusals |

## What it does not protect against

- **Impersonation.** On a server without account checks, anyone who can reach it can join as a configured player. Limit who can reach the game port, or turn on account checks.
- **What Claude says.** The character can still say something wrong or unkind. Supervise it when children are playing.
- **What the session knows about you.** Claude Code tells every session the account's email address, the home folder path and the operating system version. Nothing in the gateway stops the character from repeating them in chat. Run the session as a separate operating system user, with its own Claude account, if that matters to you.
- **Your own events.** Their commands run with full server rights.
- **The network.** The gateway speaks plain HTTP. If the channel runs on another machine, use an SSH tunnel or a TLS proxy.
- **Privacy.** Chat from configured players is sent to Claude, and the audit log keeps what the character said and did. Tell your players.

## Reporting a problem

Please use GitHub's private vulnerability reporting on this repository, not a public issue.
