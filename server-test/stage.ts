import type { CommandRunner } from "../src/rcon.ts";

export const PLAYERS = ["Alex_Test", "Robin_Test"] as const;
/** Where the stand-ins are. A flat world has its grass at -61, so feet are at -60. */
export const GROUND = -60;

const NOT_UNDERSTOOD = /<--\[HERE\]|^(?:Unknown|Incorrect|Invalid|Expected|Can't find|Failed to parse|An unexpected error)/m;
const NOBODY = /^(?:No player was found|No entity was found|)$/;
const NAMES = PLAYERS.join("|");
const standIn = (name: string) => `@e[type=minecraft:mannequin,tag=${name},limit=1]`;

/**
 * A real server without real players. Every command of the gateway goes to the server as it is, so
 * the server says whether it understands it. When it only lacks the player, the command is sent once
 * more, about a mannequin that stands in for them. What only a player can answer comes from here, in
 * the server's own words.
 */
export class Stage implements CommandRunner {
  readonly #rcon: CommandRunner;
  /** Commands the server did not understand, with its answer. Some of the gateway's code lets a failure go. */
  readonly refused: string[] = [];

  constructor(rcon: CommandRunner) {
    this.#rcon = rcon;
  }

  /** For the test itself: fails when the server does not understand it. */
  async tell(command: string): Promise<string> {
    const answer = (await this.#rcon.run(command)).trim();
    if (NOT_UNDERSTOOD.test(answer)) throw new Error(`${command}\n${answer}`);
    return answer;
  }

  /** A text in the server's own words. A name that the server does not know comes back as it is. */
  async words(key: string, ...values: string[]): Promise<string> {
    await this.tell(`scoreboard objectives add gm_words dummy ${JSON.stringify(["<<", { translate: key, with: values }, ">>"])}`);
    const list = await this.tell("scoreboard objectives list");
    await this.tell("scoreboard objectives remove gm_words");
    return /<<(.*)>>/s.exec(list)?.[1] ?? "";
  }

  async setUp(): Promise<void> {
    await this.tell("forceload add -64 -64 64 64");
    for (let tries = 0; !/^Test passed/.test(await this.tell("execute if loaded 64 64 64 if loaded -64 64 -64")); tries++) {
      if (tries > 60) throw new Error("the world did not load");
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    await this.clear();
  }

  /** An empty field with the two stand-ins on it, whatever the last test left behind. This world is only for the test. */
  async clear(): Promise<void> {
    await this.tell("kill @e");
    await this.tell(`fill -8 ${GROUND} -8 8 ${GROUND + 5} 8 minecraft:air`);
    await this.tell(`fill -8 ${GROUND - 1} -8 8 ${GROUND - 1} 8 minecraft:grass_block`);
    for (const [index, name] of PLAYERS.entries()) {
      await this.tell(`summon minecraft:mannequin ${index * 2}.5 ${GROUND} 0.5 {Tags:["${name}"]}`);
    }
  }

  async run(command: string): Promise<string> {
    const answer = (await this.#rcon.run(command)).trim();
    if (NOT_UNDERSTOOD.test(answer)) {
      this.refused.push(`${command}\n  ${answer}`);
      return answer;
    }
    if (command === "list") return `${answer.replace(/:.*$/s, "")}: ${PLAYERS.join(", ")}`;
    if (!NOBODY.test(answer) || !new RegExp(NAMES).test(command)) return answer;
    const again = command
      .replace(new RegExp(`^tp (${NAMES}) (${NAMES})$`), (_all, name, to) => `tp ${standIn(name)} ${standIn(to)}`)
      .replace(new RegExp(`((?:^|run )(?:data get entity|effect give|attribute|tp)|execute (?:in \\S+ )?(?:at|as)) (${NAMES})\\b`, "g"), (_all, start, name) => `${start} ${standIn(name)}`)
      .replace(new RegExp(`@[ae]\\[(?:type=minecraft:player,)?name=(${NAMES})`, "g"), (_all, name) => `@e[type=minecraft:mannequin,tag=${name}`)
      .replace(/,gamemode=!\w+/g, "");
    if (again !== command) {
      const second = await this.tell(again);
      if (!/^Found no elements/.test(second)) return second;
    }
    return this.#asPlayer(command);
  }

  async #asPlayer(command: string): Promise<string> {
    const [, name, what] = /^\w+ (?:show |get entity )?(\w+) (\S+)/.exec(command) ?? [];
    if (!name || !what) return "";
    if (command.startsWith("clear ")) {
      const count = command.split(" ").at(-1)!;
      return count === "0" ? this.words("commands.clear.test.single", "64", name) : this.words("commands.clear.success.single", count, name);
    }
    if (command.startsWith("dialog show ")) return this.words("commands.dialog.show.single", name);
    const own: Record<string, string> = { foodLevel: "18", XpLevel: "7", Dimension: '"minecraft:overworld"' };
    return own[what] ? this.words("commands.data.entity.query", name, own[what]) : "";
  }
}
