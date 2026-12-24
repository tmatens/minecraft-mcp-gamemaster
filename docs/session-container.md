# Run the session in a container

This is optional. It puts the character's Claude Code session in a container that keeps running, restarts by itself, and can reach two things: the gateway and Claude. It needs Docker 28 or later.

![The session container reaches the gateway, and Claude through a proxy. The internet and your home network are blocked.](session-container.svg)

| Container | What it does | What it can reach |
|---|---|---|
| `session` | Claude Code playing the character | The gateway and the proxy |
| `proxy` | Passes connections to `api.anthropic.com`, `claude.ai` and `platform.claude.com`, and refuses the rest | The internet |
| `tunnel` | Only when the gateway is on another machine: an SSH connection to it, which holds the SSH key | That machine |

The session's network has no route to the internet, to your home network or to the machine it runs on. The session runs without root, on a read-only image, with no shell or file tools and with settings it cannot change. It does hold the gateway token and its Claude login, so use a gateway token of its own.

## Start it

Do steps 1 to 4 of [Get started](../README.md#get-started) first. Then, in `examples/`:

```sh
touch secrets/claude_token
docker compose -f compose.yml -f session.yml -f session.local.yml up -d --build
docker compose -f compose.yml -f session.yml -f session.local.yml exec session claude /login
```

Open the link it prints, sign in, paste the code back and leave with `/exit`. The session notices the login within about 20 seconds and restarts with it.

To look at the session and type in it, attach to it. Leave with Ctrl+B and then D, and it keeps running.

```sh
docker compose -f compose.yml -f session.yml -f session.local.yml exec session tmux attach -t character
```

The character is `persona.md` in the same folder. Restart the `session` container after changing it.

## Follow it from your phone

Set a name before you start it, and the session appears under that name in the Claude app and on claude.ai/code. You can read along and type to the character there.

```sh
export REMOTE_CONTROL="Minecraft character"
```

This is Claude Code's [Remote Control](https://code.claude.com/docs/en/remote-control). It needs a normal login as above. A token from `claude setup-token` does not work with it. Anyone who can use your Claude account can then talk to the character as its owner. It gives them the character's tools and nothing else.

## When the character stops answering

If a player calls the character and nothing comes back for two minutes, or the session is no longer connected, the container starts the session again. It tries that three times in an hour at most, and then writes `CHARACTER_STUCK sev=crit` to its log.

A session that runs for weeks fills up with old chat. To start afresh every night, set the hour and your time zone before you start it. It waits until nobody is playing. The character's notes are kept.

```sh
export RESTART_HOUR=4 TZ=Europe/Amsterdam
```

After each start the session gets a new entry in the Claude app.

## When the login expires

A login lasts about 30 days. The `session` container writes `CHARACTER_LOGIN_EXPIRING sev=warn` to its log during the last three days. Once it has expired, the character says so in Minecraft chat, with what to do. Run the `claude /login` command above again. Nothing needs to be restarted by hand.

## When the gateway is on another machine

Use `session.tunnel.yml` instead of `compose.yml` and `session.local.yml`. Make an SSH key that is used for nothing else, and give it no passphrase, because nobody is there to type it:

```sh
ssh-keygen -t ed25519 -N "" -C gamemaster-tunnel -f secrets/tunnel_key
ssh-keyscan -t ed25519 your-server > secrets/known_hosts   # compare it with the server's own key
```

On the machine with the gateway, add the public key to `~/.ssh/authorized_keys` with these limits in front. The key can then open that one port and nothing else: no shell, no commands, no other ports.

```
restrict,port-forwarding,permitopen="127.0.0.1:8765",permitlisten="127.0.0.1:1",command="/bin/false" ssh-ed25519 AAAA... gamemaster-tunnel
```

```sh
export TUNNEL_TO=user@your-server
docker compose -f session.yml -f session.tunnel.yml up -d --build
```
