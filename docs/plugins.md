# Using plugins

No plugin is needed, but if your server has one, the character can use it. You add the plugin's command as an [event](configuration.md#events). The character can then start that event and nothing else from the plugin, because commands run with full server rights and the same plugin may also have commands that delete an arena or give away items.

This example is for an imaginary plugin with the console command `/arena start <player> <player>`:

```json
"arena_fight": {
  "description": "A friendly fight between two players in the arena. Nothing is lost.",
  "requires": ["arena"],
  "consent": "Fight in the arena?",
  "max_players": 2,
  "steps": [
    { "command": "tag {each_player} add fighter" },
    { "command": "arena start @a[tag=fighter]", "expect": "The fight begins" }
  ],
  "cleanup": ["tag @a remove fighter"]
}
```

## Before you write the event

Type the command in the server console, without the slash, and look at three things.

- **Does it work there?** The gateway runs commands as the console. Many plugin commands only work when a player types them. Look for an admin version, such as one that takes the player's name.
- **What does it answer?** You need that text for `expect`.
- **Does it ask for the players one by one?** Then `{each_player}` runs it once for each of them. If it wants all names in one command, a tag as in the example may help, if the plugin accepts selectors such as `@a[tag=fighter]`. Not every plugin does.

## `requires`: hide the event when the plugin is missing

List the commands the event needs, without the slash. While the server does not have one of them, the character does not see the event, and the gateway log says why:

```text
arena_fight: off, because the server has no command /arena
```

The gateway asks the server when it starts, each time a session asks for its list of tools, and right before the event runs. After you install the plugin, restart the character's session so it reads its list again.

This also works for commands that only newer versions of Minecraft have. It only checks that a command exists, not that the plugin is set up or that its other commands are there.

## `expect`: know that it worked

A plugin may answer "That arena is full", and the gateway cannot know that this is a refusal. Put the text that means success in `expect`. It can be a part of the answer, upper and lower case count, and colours are ignored. It may use `{player}`, `{each_player}` and the event's numbers and choices.

With any other answer the event breaks off, the cleanup runs, and the character hears that it did not work. The character never sees what the plugin said, because that can contain words a player chose. You find it in the gateway log:

```text
arena_fight: expected ["The fight begins"], but the answer was "That arena is full"
```

If a command has more than one good answer, give a list: `"expect": ["is ready", "The fight begins"]`.

Some plugins do their work in the background and answer later, or only in the log. The gateway then gets an empty answer, so leave `expect` out for them. Use a `check` a moment later if the game itself can see the difference.

## Who won?

The character only knows what the gateway tells it. A `check` can find out if the plugin leaves something the game can see, such as a tag or a score:

```json
{ "check": "execute if entity @a[name={player},tag=arena_winner]", "as": "player_won" }
```

Without that, write in the description that the character does not learn the result, so it does not make one up.

## Test it first

Try the plugin on a copy of your server before anybody's real items are at stake. A normal round usually works. These are the moments where items get lost:

- a player leaves half-way
- the server stops half-way
- the server crashes half-way (`docker kill` does that to a container)
- a player hands items to the other one and then leaves

Count what both players carry before and after each one.
