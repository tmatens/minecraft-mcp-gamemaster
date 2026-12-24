import type { CommandRunner } from "./rcon.ts";

/**
 * Knows which events cannot work because the server lacks a command, such as one from a plugin that
 * is not installed. Only a clear "there is no such command" counts: while the server does not
 * answer, an event stays as it was.
 */
export class Requirements {
  readonly #rcon: CommandRunner;
  readonly #log: (line: string) => void;
  /** Event -> the commands it cannot do without. */
  readonly #needs = new Map<string, readonly string[]>();
  readonly #missing = new Set<string>();

  constructor(rcon: CommandRunner, events: Record<string, { requires: readonly string[] }>, log = (line: string) => console.error(line)) {
    this.#rcon = rcon;
    this.#log = log;
    for (const [name, { requires }] of Object.entries(events)) if (requires.length > 0) this.#needs.set(name, requires);
  }

  /** The first command an event is missing, or undefined when nothing is known to be missing. */
  lacks(event: string): string | undefined {
    return this.#needs.get(event)?.find((command) => this.#missing.has(command));
  }

  /** Asks the server again, about one event or all of them, and logs what changed. Fails when the server does not answer. */
  async check(event?: string): Promise<void> {
    const about = [...this.#needs].filter(([name]) => event === undefined || name === event);
    for (const command of new Set(about.flatMap(([, commands]) => commands))) {
      const there = await this.#exists(command);
      if (there === undefined || there !== this.#missing.has(command)) continue;
      if (there) this.#missing.delete(command);
      else this.#missing.add(command);
      const names = [...this.#needs].filter(([, commands]) => commands.includes(command)).map(([name]) => name);
      this.#log(`${names.join(", ")}: ${there ? `the server now has the command /${command}` : `off, because the server has no command /${command}`}`);
    }
  }

  async #exists(command: string): Promise<boolean | undefined> {
    // A server with plugins answers "help" in its own way, but keeps the game's own one under this name.
    let answer = (await this.#rcon.run(`minecraft:help ${command}`)).trim();
    // The game without plugins does not know that name.
    if (answer.includes("<--[HERE]")) answer = (await this.#rcon.run(`help ${command}`)).trim();
    if (answer.startsWith(`/${command}`)) return true;
    return answer.startsWith("Unknown command") ? false : undefined;
  }
}
