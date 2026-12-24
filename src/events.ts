import { open, stat } from "node:fs/promises";

export type GameEvent = {
  id: number;
  time: string;
  type: "chat" | "join" | "leave" | "death" | "advancement" | "stranger" | "reminder" | "result" | "choice";
  player: string;
  text: string;
};
export type ParsedEvent = Omit<GameEvent, "id" | "time">;

const PREFIX = /^\[[^\]]+\] \[([^\]]*)\/INFO\]: (.*)$/;
const CHAT = /^(?:\[Not Secure\] )?<([A-Za-z0-9_]{1,16})> (.*)$/;
const PRESENCE = /^([A-Za-z0-9_]{1,16}) (joined|left) the game$/;
const DEATH =
  /^([A-Za-z0-9_]{1,16}) ((?:was|died|drowned|fell|blew|burned|went|walked|tried|hit|starved|suffocated|froze|withered|experienced|discovered|didn't|left the confines)\b.*)$/;
const ADVANCEMENT =
  /^([A-Za-z0-9_]{1,16}) has ((?:made the advancement|completed the challenge|reached the goal) \[.{1,100}\])$/;
const FORMATTING = /\u001b\[[0-9;]*m|\u00a7./g;
const LINE_BREAKS = /[\u2028\u2029]/g;

/**
 * Every word the game itself uses in a death message, and the names of its creatures. A death
 * message can also carry the name of a mob, an item or another player, and anybody can choose
 * those, so a word that is not here and is not a listed player is replaced.
 */
const DEATH_WORDS = new Set(
  (
    "was were slain shot pummeled pricked killed blown up burned burnt squashed squished impaled skewered stung " +
    "fireballed frozen struck doomed poked obliterated roasted speared by using to death while whilst trying escape " +
    "fighting fell from off a an the high place ladder vines some weeping twisting scaffolding out of world into lava " +
    "fire void water drowned went in flames walked on danger zone due cactus hit ground too hard experienced kinetic " +
    "energy died starved suffocated wall withered away discovered floor tried swim froze left confines this didn't " +
    "want live same as magic sonically-charged shriek falling anvil block stalactite stalagmite lightning sweet berry " +
    "bush intentional game design fireworks with bang because and for it crisp hurt climbing fall far cramming " +
    "zombie skeleton creeper spider cave enderman witch slime phantom husk stray blaze ghast magma cube wither " +
    "piglin brute hoglin zoglin zombified pillager vindicator evoker ravager vex guardian elder shulker silverfish " +
    "endermite warden iron golem wolf bee llama polar bear dolphin panda goat pufferfish ender dragon bogged breeze " +
    "villager trader creaking player arrow trident tnt bed respawn anchor skull fireball"
  ).split(" "),
);

/** The names an owner gave to creatures in the config's events, which a death message may keep. */
export function namesInEvents(events: Record<string, { steps: object[] }>): string[] {
  const names = Object.values(events).flatMap((event) =>
    event.steps.flatMap((step) => ("command" in step ? [...String(step.command).matchAll(/CustomName:"([^"\\{}]{1,40})"/g)].map((found) => found[1]!) : [])),
  );
  return [...new Set(names)];
}

function plainDeath(text: string, players: ReadonlySet<string>, ownNames: readonly string[]): string {
  const own = ownNames.find((name) => text.includes(name));
  if (own) {
    const parts = text.split(own).map((part) => plainDeath(part.trim(), players, ownNames));
    return parts.join(` ${own} `).replace(/ +/g, " ").trim();
  }
  if (text === "") return "";
  const words = text.split(/\s+/).map((word) => {
    const bare = word.replace(/^[^\p{L}\p{N}_]+|[^\p{L}\p{N}_]+$/gu, "");
    return players.has(bare) || DEATH_WORDS.has(bare.toLowerCase()) ? bare : "(a name)";
  });
  return words.filter((word, index) => word !== "(a name)" || words[index - 1] !== "(a name)").join(" ");
}
const MAX_TEXT = 500;

/** Remove control characters and angle brackets, so player text cannot look like markup to the model. */
export function cleanText(text: string): string {
  return text
    .replace(/[\p{C}\u2028\u2029]/gu, " ")
    .replaceAll("<", "‹")
    .replaceAll(">", "›")
    .slice(0, MAX_TEXT)
    .trim();
}

/** Turn one server log line into an event, or undefined. Unknown players are dropped. */
export function parseLine(line: string, players: ReadonlySet<string>, ownNames: readonly string[] = []): ParsedEvent | undefined {
  const prefix = PREFIX.exec(line.replace(FORMATTING, "").replace(LINE_BREAKS, " ").trimEnd());
  if (!prefix) return undefined;
  const body = prefix[2]!;

  const fromChatThread = prefix[1]!.startsWith("Async Chat Thread");
  const chat = CHAT.exec(body);
  if (chat) {
    // Where names are not checked, a player called "<Somebody>" makes their own join or death read as chat
    // from Somebody. Real chat that says exactly that is rare enough to give up.
    const tail = `x ${chat[2]!}`;
    if (!fromChatThread && (PRESENCE.test(tail) || DEATH.test(tail) || ADVANCEMENT.test(`x has ${chat[2]!}`))) return undefined;
    return players.has(chat[1]!) ? { type: "chat", player: chat[1]!, text: cleanText(chat[2]!) } : undefined;
  }
  // Only chat comes from the chat thread, so nothing typed there may pass as a join or a death.
  if (fromChatThread) return undefined;

  const message = body.replace(/^System chat: /, "");
  const presence = PRESENCE.exec(message);
  if (presence) {
    // The owner should hear that somebody unlisted came or went, but their name is their own text, so it stays out.
    if (!players.has(presence[1]!)) {
      return { type: "stranger", player: "", text: `someone who is not on the player list ${presence[2]} the game` };
    }
    const type = presence[2] === "joined" ? "join" : "leave";
    return { type, player: presence[1]!, text: `${presence[2]} the game` };
  }
  const advancement = ADVANCEMENT.exec(message);
  if (advancement) {
    if (!players.has(advancement[1]!)) return undefined;
    return { type: "advancement", player: advancement[1]!, text: cleanText(advancement[2]!) };
  }
  const death = DEATH.exec(message);
  if (death && players.has(death[1]!)) return { type: "death", player: death[1]!, text: plainDeath(cleanText(death[2]!), players, ownNames) };
  return undefined;
}

/** Recent events plus live subscribers. A client that reconnects can resume from the last id it saw. */
export class EventBus {
  #events: GameEvent[] = [];
  #listeners = new Set<(event: GameEvent) => void>();
  #nextId: number;
  readonly #keep: number;

  // Ids start at the clock, so they keep increasing across gateway restarts.
  constructor(keep = 200, firstId = Date.now()) {
    this.#keep = keep;
    this.#nextId = firstId;
  }

  publish(event: ParsedEvent): void {
    const full = { id: this.#nextId++, time: new Date().toISOString(), ...event };
    this.#events.push(full);
    if (this.#events.length > this.#keep) this.#events.shift();
    for (const listener of this.#listeners) listener(full);
  }

  get listeners(): number {
    return this.#listeners.size;
  }

  since(id: number): GameEvent[] {
    return this.#events.filter((event) => event.id > id);
  }

  subscribe(listener: (event: GameEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}

/** Follow a log file by polling, starting at its end. Survives rotation, truncation and a missing file. */
export function followFile(
  path: string,
  onLine: (line: string) => void,
  intervalMs = 500,
  onError: (error: Error) => void = () => {},
): () => void {
  let position = -1; // -1: not started
  let inode = 0;
  let rest: Buffer = Buffer.alloc(0);
  let stopped = false;

  const poll = async () => {
    const info = await stat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (!info) {
      position = 0; // a file that appears later is new, so it is read from its start
      rest = Buffer.alloc(0);
      return;
    }
    if (position === -1) position = info.size;
    else if ((inode !== 0 && inode !== info.ino) || info.size < position) {
      position = 0;
      rest = Buffer.alloc(0);
    }
    inode = info.ino;
    if (info.size <= position) return;

    const file = await open(path, "r");
    try {
      const chunk = Buffer.alloc(Math.min(info.size - position, 1 << 20));
      const { bytesRead } = await file.read(chunk, 0, chunk.length, position);
      position += bytesRead;
      rest = Buffer.concat([rest, chunk.subarray(0, bytesRead)]);
    } finally {
      await file.close();
    }
    let end: number;
    while ((end = rest.indexOf(10)) >= 0) {
      const line = rest.toString("utf8", 0, end);
      // Moved on first: a line that makes the handler throw must not be read again on every poll.
      rest = rest.subarray(end + 1);
      onLine(line);
    }
  };

  void (async () => {
    while (!stopped) {
      await poll().catch(onError);
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  })();
  return () => {
    stopped = true;
  };
}
