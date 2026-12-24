# Security

## What this design assumes

- Anything typed in game chat may be hostile, including text that tries to instruct the model.
- Player names prove nothing on a server that runs without account checks.
- The model may be fooled. A fooled model must not be able to do lasting harm.

## What enforces it

| Risk | Control |
|---|---|
| Chat talks Claude into a server command | No action takes a command. Every input is checked against a fixed list or a strict type |
| Chat pretends to be a join, a death, another player or a system message | Nothing from the chat thread can be a join, a death or an advancement, and a line that reads as one is not taken as chat. Angle brackets, control characters and line separators are replaced |
| A stranger joins and talks to Claude | Their chat, joins and deaths are dropped before Claude sees them. Where they appear in a listed player's death message, by name or through a renamed weapon or mob, that part is replaced with `(a name)` |
| Too many gifts, heals, moves or messages | Limits in the gateway, not in the prompt |
| A player gets a false "the owner allows it" written into the notes | Notes cannot widen anything: every limit above applies whatever a note says. Notes are capped at 50 of 300 characters, cleaned like chat, and each change is in the audit log |
| Somebody floods chat, or joins and leaves over and over, to run up your usage | Events passed to the session are limited per player and in total each minute. The notice about an unlisted player carries no name and is limited to two a minute. Dropped lines stay in the audit log |
| Claude is talked into sending a player to made-up coordinates | A move only goes to a place in the config or to a death spot that the game reported to the gateway |
| A player talks Claude into harmful effects, endless night or a storm of sounds | Effects, sounds and particles come only from your lists, with your time limits. Time and weather are off unless you turn them on, and limited per hour. All of it counts against the overall limit |
| One player is moved to another to be trapped or hurt | Moves are limited per player per hour and the moved player gets 30 seconds of protection. The gateway only moves somebody who wrote the other player's name, a nickname or a gather word from your config in chat within the last minute, or who clicked Yes on their own screen. It does not understand the sentence, so "not to Robin" also counts as naming Robin |
| A player talks Claude into doing something risky to somebody else | An event with a `consent` question starts only after every player in it has clicked Yes on their own screen. The gateway asks, in your words, and a yes counts once, for two minutes, and only for what was asked. Events without that question rely on the model to ask |
| A menu misleads a player, or a click is faked | The text goes through the same filter as chat, and menus are limited per player. A click is a number that only the gateway can match to a button, on the menu that is open now, and only for the player who has it open. A player can type the number by hand, which does the same as clicking |
| A treasure hunt damages what somebody built, or gives too much | The barrel only goes into empty air above ground, and is taken away afterwards unless it holds what a player left. Prizes come from your item list with the same most per item as a gift. Hunts are limited per hour, one at a time |
| A race moves somebody, changes the world or is never over | Nobody is moved and no block is placed. A race reads where the racers are, and shows them titles, sounds and particles. To make up a course the gateway looks at no more than 320 places around the player, at most six times in five minutes. The one thing left in the world is a floating text with the record at a track of your own, which you can turn off. Each race has a time limit |
| A player has the character set reminders without end, to keep it busy | At most ten wait at once, each from 10 seconds to an hour, and each counts against the limit on events when it fires. They are kept over a restart, and one that is more than an hour late is dropped. A reminder is the model's own cleaned text, and it widens nothing |
| A player logs out half-way through an event, so its cleanup misses them | A cleanup is written down before the event starts and stays owed until it has run with the player online: on their next join, or when the gateway starts. The player of a running event cannot be moved away from it. Creatures an event summoned can still be left behind if the player logs out, so do not make them invulnerable |
| A mob or item is named so that the game's answer to an event's check reads as an instruction | A check returns a number and nothing else. It must be a question (`execute if` or `execute unless`), and it is a line you wrote |
| A plugin's answer holds words that a player chose | Only the owner sees an answer that does not match `expect`, in the gateway log. The character hears that the command did not work. A command without `expect` works as before: when the game or a plugin refuses it in the game's own wording, the character sees up to 200 characters of that |
| Claude is talked into scaling an event beyond what you meant | Numbers are whole, inside the range in the config, and the steps of an event may run at most 300 commands. The lines under `repeat` come on top: at most five, once a second, while the event waits. Measuring a jump only reads from the game |
| Claude reaches your files, shell or other tools | `examples/play.sh` starts a session that has none, and that does not load your personal instruction files, saved notes or account connectors. It still reads managed settings, if your organisation set any. Claude Code changes often, so after an update ask the session to list every tool it has |
| The RCON password leaks to the model | Only the gateway reads it, from a file |
| Something else calls the gateway | A token is required, browser requests are refused, and it listens on localhost unless you change that |
| You need to know what happened | The audit log holds every line passed to the session and every action request that passes the token check, including refusals and requests for actions that do not exist. An action is written down before it runs, and does not run if that fails |
| The character posts a link, an email address or a word you ruled out | `say` refuses the line in the gateway |

## What it does not protect against

- **Impersonation.** On a server without account checks, anyone who can reach it can join as a configured player. Limit who can reach the game port, or turn on account checks.
- **What Claude says.** The character can still say something wrong or unkind. The filter on links and listed words catches the usual ways around it, such as "example dot com", but not look-alike letters or every spelling, and it does not judge meaning.
- **What the session knows about you.** Claude Code tells every session the account's email address, the home folder path and the operating system version. Nothing in the gateway stops the character from repeating them in chat. Run the session as a separate operating system user, with its own Claude account, if that matters to you.
- **Your own events.** Their commands run with full server rights.
- **Command feedback.** `quiet_menus` turns off the game's replies to commands for the whole server, also for your own operators. It is off unless you turn it on.
- **The network.** The gateway speaks plain HTTP. If the channel runs on another machine, use an SSH tunnel or a TLS proxy.
- **Privacy.** Chat from configured players is sent to Claude, and the audit log keeps what they typed and what the character said and did. Claude Code also keeps its own transcript of each session under `~/.claude/projects/`. Tell your players, and treat both as private.
- **Limits live in memory.** Hourly limits and cooldowns start again when the gateway restarts. Somebody who can restart the gateway already controls it, but a crash loop would loosen them.
- **Slow lookups.** `locate` can hold the game up for a few seconds when what it looks for is far away. It is limited per hour; set `lookups_per_hour` to 0 to turn it off.

## When children play

Adult supervision is required. This is the position the design takes, not a formality.

- An adult starts the session, stays within reach of it, and can stop it at any moment. Stopping the session silences the character.
- The session is told that children may be playing. It is asked to tell the adult at once when a player seems upset, mentions being hurt, bullied or unsafe, or shares personal details, and not to ask for more. This is guidance to the model, so it can fail.
- The audit log is a full transcript. Read it after a session you did not watch closely.
- Nothing here limits how long or when anyone plays. That stays with the adult.

## Reporting a problem

Please use GitHub's private vulnerability reporting on this repository, not a public issue.
