# Configuration

[`examples/config.json`](../examples/config.json) shows everything except race tracks. Unknown keys are an error.

| Key | Meaning |
|---|---|
| `character` | Name and chat colour. Optionally `body`: the tag of a creature or armour stand in your world that stands for the character, such as one made with `/summon chicken ~ ~ ~ {Tags:["clucky"],NoAI:1b}`. It turns to a player within 24 blocks who writes in chat. Also optionally `away_message`: said once in game chat when nobody has been playing the character for two minutes. `problem_messages` replaces the texts for a session that cannot reach Claude; see [below](#hearing-about-it-when-the-character-goes-quiet) |
| `players` | The only players who are heard or acted on |
| `places` | Named landing spots. A move is refused if the spot is blocked or has no floor |
| `items` | Approved items, and the most per gift |
| `events` | Scripts you wrote, such as a boss fight or a prize. See [Events](#events) |
| `look_nearby` | `true` lets the character look at blocks and into chests within 5 blocks of a player. Off unless you turn it on. See [Looking around](#looking-around) |
| `trades` | Swaps the character may offer, at your price. See [Trades](#trades) |
| `quick_races` | Whether the character may start a race on a course the gateway makes up. On unless you turn it off. See [Races](#races) |
| `tracks` | Race tracks you built |
| `effects` | Effects it may give, each with the longest time and the strength |
| `sounds`, `particles` | Sounds it may play and particles it may show |
| `world` | Whether it may change the time of day and the weather. Both are off unless you turn them on |
| `never_say` | Words or phrases the character must not say. Anything that looks like a link, a server address or an email address is refused too |
| `limits` | Actions per minute; gifts, heals, moves, effects and rescues per player per hour; world changes and searches per hour; experience levels per gift (0 turns that off). Also how many chat lines and other events reach the session each minute, per player and in total; the rest are dropped, which caps what a flood of chat can cost you |

## Treasure hunts

Set `treasure_hunts_per_hour` in `limits` to let the character hide a barrel with one to three approved items on the ground near a player. It is off by default, because it puts a block into your world for a while.

- The barrel goes into empty air on solid ground in the overworld, 12 to 100 blocks away. It never replaces a block, and it is taken away when it has been emptied, when the time runs out, or when the character ends the hunt.
- The character is not told the coordinates. `treasure_clue` gives it the distance, the direction, the height and the kind of land, seen from a player, so it can make up riddles.
- The barrel sparkles for a player within 14 blocks.
- A result event says when it was found and which players were next to it.
- If a player puts something of their own in the barrel, it stays.

## Looking around

`"look_nearby": true` adds three actions. All of them only look, from where a player stands, and none reaches further than 5 blocks, except to the walls of a room (16 blocks).

- `count_nearby` adds up items the player carries and items in chests, barrels and shulker boxes. "What do I still need for 15 bookshelves?" then includes the chests.
- `find_blocks` counts one kind of block and says where the nearest ones are.
- `check_room` measures the room a player stands in and finds places darker than a light level.

The gateway cannot tell whose chest it is, so a player who stands next to somebody else's chest can have it counted. That is why this is off at first. `limits.looks_per_player_per_hour` is 20 unless you change it.

## Trades

```json
"trades": {
  "lapis": { "takes": { "item": "minecraft:iron_ingot", "count": 16 }, "gives": { "item": "minecraft:lapis_lazuli", "count": 8 } }
}
```

The character can offer these swaps and cannot change the price. The player clicks yes on their own screen before anything is taken. If the game refuses to hand over the other half, the player gets their items back. `limits.trades_per_player_per_hour` is 6 unless you change it. Avoid a pair of trades that makes something out of nothing, such as iron to lapis and more iron back.

## Races

There is nothing to set up. When a player asks for a race, the gateway makes up a course on the land around them and runs it, for one player against the clock or for several.

- The character picks a length: `short` (about 100 blocks), `medium` (200) or `long` (300). `again` runs the last course once more, with its best times. A new course starts with none.
- The course begins and ends where the player stands. It keeps to ground a player can walk on, goes round water and steep places, and goes out and back where a loop does not fit.
- It places no blocks. A tall column of sparkles marks the next checkpoint, and the screen shows an arrow and the distance.
- It needs open ground in the overworld: not a cave, a roof or a tree top. In a small clearing or on a small island only the short one may fit.
- It only knows the ground in steps of ten blocks, so there can be a fence, a wall or a ditch on the way. Going around is fine, as only the checkpoints count. The character can stop a race.

Set `"quick_races": false` to turn this off.

### A track of your own

If you built a race track, add it to `tracks` as well.

```json
"tracks": {
  "meadow": {
    "description": "Across the meadow, over the bridge and back to the well.",
    "start": { "x": 100, "y": 64, "z": 100 },
    "checkpoints": [{ "x": 160, "y": 66, "z": 100 }, { "x": 160, "y": 64, "z": 140 }],
    "finish": { "x": 100, "y": 64, "z": 140 },
    "radius": 3
  }
}
```

To find a position, stand there, press F3 and read "Block". `radius` is how close counts as reaching a point, in every direction, up and down too.

| Option | Default | Meaning |
|---|---|---|
| `checkpoints` | none | Up to 30, reached in this order. Without them any way to the finish counts, so put one wherever somebody could cut a corner |
| `radius` | 3 | From 1 to 16 blocks. Points next to each other must be more than twice this apart |
| `dimension` | `minecraft:overworld` | Where the whole course is |
| `time_limit_s` | 300 | Who is not at the finish by then did not finish |
| `max_players` | 4 | The most in one race, up to 10 |
| `record_sign` | true | Lets the record float over the finish |

For both kinds of race:

- Everybody must be within 16 blocks of the start. For your own track, the character can bring players there if you also make the start one of your `places`.
- Each racer sees 3, 2, 1, GO!, then the time and the way to the next point. Who leaves the start too early has to go back to it.
- The character can give somebody a head start of up to 60 seconds. Each time counts from the racer's own signal, so records stay fair.
- Times are good to about a tenth of a second. Two racers less than a twentieth apart at the finish are tied.
- Who dies, leaves the server or switches to creative mode does not get a time. Riding, gliding and ender pearls are allowed, so agree on that before the race.
- The best time of each player on a track is kept in `races.json` in the data folder. When you change the track, its records start again.
- No event can run during a race. The character can stop a race early.
- The floating record, which only your own tracks have, is a text in the world. After you remove a track, or turn the sign off, take it away while standing near it: `/kill @e[type=text_display,tag=gm_race_meadow]`.
- The game reports every RCON command to operators in chat, which is a few lines a second during a race. Set `broadcast-rcon-to-ops=false` in `server.properties` to turn that off.

## Events

An event is a list of steps the character can start by name. The commands in it run with full server rights, so review them like code. The boss fight in [`examples/config.json`](../examples/config.json) shows everything below.

**Steps**

- `command` runs a game command. `{player}` is the chosen player. `times` repeats it. `expect` is the text in the answer that means it worked; see [Using plugins](plugins.md).
- `wait_ms` waits, up to ten seconds per step.
- `check` asks the game a yes-or-no question (`execute if ...`). The character is told only the count, under the name in `as`. `end_event_if` ends the event when the count is zero (`none`) or not (`some`).

**Numbers.** `numbers` are whole numbers the character may pick inside your range, used as `{name}` or as a step's `times`. One event can then be easy for a younger player and hard for an older one.

**Teams.** `max_players` above 1 lets players do an event together, such as one boss for everybody. The players must be within 24 blocks of each other when it starts.

- `{player}` is the first player of the team who is still in. Use it for what happens once, such as `summon`.
- `{each_player}` runs the command once for every player who is still in. Use it for titles, effects and prizes. In a check it counts the players for whom the answer is yes.
- A number with `"per_player": true` is multiplied by the size of the team, up to 1000. Use it for a boss's health.
- A player who dies or leaves is out, and the others go on. The event stops when nobody is left. The result names everybody who took part and who was out before the end.

**Choices.** `choices` are lists the character picks from: each option has a name the character sees, and the piece of command you wrote for it. An option can be a whole command, and can use the numbers and the other choices. A choice the character leaves out is picked at random.

**Texts.** `texts` are words the character makes up, such as the name of a boss. Only letters, digits, spaces, `-` and `'` are accepted, and `never_say` applies.

Together they let the character invent its own version of an event from parts you approved:

```json
"make_a_boss": {
  "description": "Make up a boss: name it, pick a creature and a surprise.",
  "numbers": { "health": { "min": 40, "max": 200 } },
  "texts": { "name": { "max_length": 28 } },
  "choices": {
    "creature": { "zombie": "minecraft:zombie", "spider": "minecraft:spider" },
    "surprise": {
      "fast": "execute as @e[tag=my_boss] run effect give @s minecraft:speed 60 1",
      "lights_out": "effect give {player} minecraft:darkness 10"
    }
  },
  "steps": [
    { "command": "execute at {player} run summon {creature} ~ ~ ~ {PersistenceRequired:1b,Tags:[\"my_boss\"],CustomName:\"{name}\",Health:{health}f,attributes:[{id:\"minecraft:max_health\",base:{health}}]}" },
    { "check": "execute if entity @e[tag=my_boss]", "as": "left", "end_event_if": "none" },
    { "wait_ms": 10000 },
    { "command": "{surprise}" },
    { "wait_ms": 10000 }
  ],
  "cleanup": ["kill @e[tag=my_boss]"]
}
```

**Long events.** An event with more than ten seconds of waiting runs in the background, and the character is told how it ended. Every check it has reached is asked again every two seconds while it waits. The event stops, and is not reported as won, when its player dies or leaves, or the last player of a team does. This needs the game's death messages to be on.

**Repeat.** `repeat` holds up to five commands that run once a second during the waits of a long event. The example fight uses it to show the boss's health in a bar at the top of the screen, for everybody within 48 blocks.

**Moments.** `moments` holds up to three things that happen once, as soon as a question gets a yes. Each second of waiting asks again. This one slows the game down for three seconds when the boss has 20 health or less:

```json
"repeat": ["execute as @e[tag=my_boss] store result score #boss gm_boss run data get entity @s Health"],
"moments": [
  {
    "when": "execute if score #boss gm_boss matches 1..20",
    "steps": [{ "command": "tick rate 8" }, { "wait_ms": 3000 }, { "command": "tick rate 20" }]
  }
],
"cleanup": ["tick rate 20", "scoreboard objectives remove gm_boss"]
```

Add the objective in the first steps (`scoreboard objectives add gm_boss dummy`). Put everything a moment changes back in `cleanup`: it also runs when a player leaves half-way or the gateway restarts. `tick rate` is felt by everybody on the server.

**Attacks you can dodge.** Warn first, wait two seconds, then hurt only the players of the event who are still too close:

```json
{ "command": "title {each_player} actionbar {\"text\":\"Look out! Get away!\"}" },
{ "wait_ms": 2500 },
{ "command": "execute at @e[tag=my_boss,limit=1] as @a[name={each_player},distance=..6] run damage @s 4 minecraft:mob_attack by @e[tag=my_boss,limit=1]" }
```

**Mystery prizes.** `loot give {player} loot {pools:[...]}` rolls a prize from a list you write into the command, so no data pack is needed. On Minecraft 26.3 an amount is written as `modifier:[{type:"minecraft:set_count",count:12}]` in the entry. The older `functions:[{function:...}]` is ignored without an error, and the player gets one item, so try a new prize list once and count what arrives. The game's own tables, such as `minecraft:chests/simple_dungeon`, also give things you did not choose.

**Fight levels.** With `levels` the gateway sets how hard an event is, and the character cannot choose those numbers:

```json
"levels": [
  { "numbers": { "health": 60, "hit": 1 }, "choices": { "help": "lots" }, "prize": "2 levels" },
  { "numbers": { "health": 100, "hit": 2 }, "choices": { "help": "some" }, "prize": "3 levels" }
],
"won": { "stayed": "some", "left": "none" }
```

`won` says which checks mean a win. After a fight alone, the player's level goes up when they won without dropping below half their hearts, stays after a close win, and goes down after a loss. Leaving the game or a restart changes nothing. A team fights at the level of whoever is lowest, and no level changes. `start_levels` at the top of the config sets where each player begins; without it that is 1. With the action `fight_level` a player can ask for easier or harder, and choose how much help they want. The levels are kept in `levels.json` in the data folder. To start again, change that file while the gateway is stopped.

**Quiet menus.** After a click in a menu, the game shows the player a line such as "Triggered [gm_pick]". Set `"quiet_menus": true` at the top level to hide it. This turns off the game rule `send_command_feedback` for the whole server, so players also stop seeing the answers to commands they type themselves. The gateway still gets its answers.

**Consent.** For an event that can hurt or annoy, set `consent` to a question, for example `"consent": "Launch you {blocks} blocks up?"`. The gateway then opens that question on the screen of every player who takes part, and starts the event only after each of them has clicked Yes. The character cannot answer for them. A yes lasts two minutes, counts once, and only for the numbers, choices and players that were asked about. Moving a player to another player works the same way, unless the player who is moved just asked for it in chat. That means they wrote the other player's name, one of that player's `nicknames` (`{"Robin_Test": ["rob"]}`), or one of your `gather_words` (`["regroup"]`).

**Cleanup.** `cleanup` runs before the first step and at the end, even when a step fails. If the player has left or the server does not answer, the cleanup stays owed and runs when that player is next online.

**Plugins.** An event can use a plugin's command. `requires` hides the event while the server does not have that command. See [Using plugins](plugins.md).

**While an event runs,** the players in it cannot be moved, and `shoo_monsters` is refused because it would take the boss too.

**Writing a fight**

- Summon mobs at the player's own position (`~ ~ ~`). A spot a few blocks away can be inside a wall, where the mob suffocates.
- Give them `PersistenceRequired:1b`. The game removes other monsters when nobody is near, and an empty arena looks like a win.
- Check that the player stayed as well, as the example does with a marker.
- A count cannot tell who beat the boss, so a friend's help counts.

## Environment variables

The gateway is configured with environment variables:

| Variable | Default |
|---|---|
| `GAMEMASTER_CONFIG` | required |
| `GAMEMASTER_TOKEN_FILE` | required, 32 characters or more |
| `RCON_PASSWORD_FILE` | required |
| `MINECRAFT_LOG` | required, path to `latest.log` |
| `RCON_HOST`, `RCON_PORT` | `127.0.0.1`, `25575` |
| `GAMEMASTER_HOST`, `GAMEMASTER_PORT` | `127.0.0.1`, `8765` |
| `GAMEMASTER_AUDIT_FILE` | standard output only. With a file, the log goes to both, so it outlives the container; the file is limited to 20 MB, plus one older file. One line for everything the session heard and for every action, so it reads as a transcript |
| `GAMEMASTER_DATA_DIR` | not set: the character has no notes, and reminders, death spots, race records, owed event cleanups, fight levels and a hidden treasure are forgotten when the gateway restarts |

## Hearing about it when the character goes quiet

If a player is online and no session is connected for two minutes, or a player calls the character by name and nothing comes back for two minutes, the gateway writes `CHARACTER_ABSENT sev=warn reason=disconnected` (or `reason=silent`) to its log, and `CHARACTER_BACK sev=info` when it is over. Point your log alerts at that line to hear about it before the children do.

A session in the [container](session-container.md) also reports why it cannot play. The gateway then says so in Minecraft chat, with what the owner should do, and says it again (at most every five minutes) when a player calls the character:

| Reason in the log | What happened | Default message |
|---|---|---|
| `login_missing` | Nobody has signed in to Claude yet | I am not signed in to Claude yet. Server owner: run "claude /login" where my session runs. |
| `login_expired` | The Claude login has expired or was refused | My Claude login has expired. Server owner: run "claude /login" where my session runs. |
| `usage_limit` | The Claude plan has no usage left for now | My owner's Claude usage limit is reached. I will be back when it resets. |

Change a text with `character.problem_messages`, for example `{ "login_expired": "I need a nap. Ask a grown-up to sign me in." }`. Every player can read these, so leave out addresses and passwords. The session can only send the reason, never words of its own.

## What the character hears

Public chat, joins, leaves, deaths and advancements of the players in the config. It does not hear commands, private messages, `/me`, or chat that a plugin keeps to a group. When somebody else joins or leaves, the session is told that an unlisted player did, without the name, and nothing they type is passed on. A death message keeps only the game's own words and the names of listed players; the name of anything else that killed them, or of the weapon, is shown as `(a name)`, because anyone can choose those.
