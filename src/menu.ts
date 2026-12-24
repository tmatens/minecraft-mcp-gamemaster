import type { CommandRunner } from "./rcon.ts";

const OBJECTIVE = "gm_pick";
/** A menu nobody answers is forgotten after this long. A click after that does nothing. */
const OPEN_MS = 120_000;
/** Numbers per menu, so a click on an old menu is not taken for one on the new menu. */
const STEP = 10;
export const MOST_OPTIONS = 6;
/** Called for a click in place of the usual words, with the number of the button. Returns what the character hears. */
type Picked = (index: number) => string;
type Open = { base: number; options: string[]; until: number; picked: Picked | undefined };

/**
 * Shows a player a window with buttons and hears which one they click. A click runs the game's own
 * "trigger" command, the one way for a player without rights to send a number, and the number is
 * then looked up in the list the character made. So a player can never send words this way.
 */
export class Menus {
  readonly #rcon: CommandRunner;
  readonly #tell: (player: string, text: string) => void;
  readonly #quiet: boolean;
  readonly #open = new Map<string, Open>();
  #count = 0;
  #timer: NodeJS.Timeout | undefined;
  #looking = false;

  constructor(rcon: CommandRunner, tell: (player: string, text: string) => void, quiet = false) {
    this.#quiet = quiet;
    this.#rcon = rcon;
    this.#tell = tell;
  }

  watch(everyMs = 1000): void {
    this.#timer = setInterval(() => {
      if (this.#looking || this.#open.size === 0) return;
      this.#looking = true;
      this.look()
        .catch(() => {}) // The game did not answer. The next look asks again.
        .finally(() => (this.#looking = false));
    }, everyMs);
    this.#timer.unref();
  }

  close(): void {
    clearInterval(this.#timer);
  }

  /** Texts are shown as they are, so the caller checks them first. Returns false when the game refuses. */
  async show(player: string, title: string, text: string, options: string[], picked?: Picked, now = Date.now()): Promise<boolean> {
    this.#count = (this.#count + 1) % 10_000;
    const base = this.#count * STEP + STEP;
    // Set each time, so a new world needs no extra step.
    if (this.#quiet) await this.#rcon.run("gamerule minecraft:send_command_feedback false");
    // It is there already after the first time, and the game says so.
    await this.#rcon.run(`scoreboard objectives add ${OBJECTIVE} trigger`);
    await this.#rcon.run(`scoreboard players set ${player} ${OBJECTIVE} 0`);
    await this.#rcon.run(`scoreboard players enable ${player} ${OBJECTIVE}`);
    const buttons = options.map((label, index) => `{label:${JSON.stringify(label)},action:{type:"minecraft:run_command",command:"trigger ${OBJECTIVE} set ${base + index}"}}`);
    const answer = await this.#rcon.run(
      `dialog show ${player} {type:"minecraft:multi_action",title:${JSON.stringify(title)},body:[{type:"minecraft:plain_message",contents:${JSON.stringify(text)}}],` +
        `columns:1,pause:false,${picked ? "" : 'exit_action:{label:"Not now"},'}actions:[${buttons.join(",")}]}`,
    );
    if (!/^Displayed/.test(answer.trim())) return false;
    this.#open.set(player, { base, options, until: now + OPEN_MS, picked });
    return true;
  }

  async look(now = Date.now()): Promise<void> {
    for (const [player, menu] of [...this.#open]) {
      const value = Number(/ has (-?\d+) /.exec(await this.#rcon.run(`scoreboard players get ${player} ${OBJECTIVE}`))?.[1] ?? 0);
      // Another menu may have been opened while the game was thinking.
      if (this.#open.get(player) !== menu) continue;
      const label = menu.options[value - menu.base];
      if (label !== undefined) {
        this.#open.delete(player);
        this.#tell(player, menu.picked?.(value - menu.base) ?? `clicked "${label}" in your menu`);
      } else if (value !== 0) {
        // An old menu, or a number typed by hand. It may be tried again.
        await this.#rcon.run(`scoreboard players set ${player} ${OBJECTIVE} 0`);
        await this.#rcon.run(`scoreboard players enable ${player} ${OBJECTIVE}`);
      }
      if (now >= menu.until) this.#open.delete(player);
    }
  }
}
