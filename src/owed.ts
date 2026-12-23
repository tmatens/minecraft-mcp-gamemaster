import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import * as z from "zod";

const stored = z.array(
  z.strictObject({ id: z.string(), player: z.string(), event: z.string(), commands: z.array(z.string()).max(20) }),
);
export type Owed = z.infer<typeof stored>[number];

/**
 * Cleanups that have been promised but not finished. An event writes its cleanup here before its
 * first command, and takes it out only when the cleanup ran with the player present. So a player
 * who logs out half-way, a server that stops answering or a gateway restart leaves a debt that is
 * paid when the player is next seen, and not a lasting change to the game.
 */
export class OwedCleanups {
  readonly #path: string | undefined;
  #owed: Owed[];

  constructor(path?: string) {
    this.#path = path;
    this.#owed = path && existsSync(path) ? stored.parse(JSON.parse(readFileSync(path, "utf8"))) : [];
  }

  for(player: string): readonly Owed[] {
    return this.#owed.filter((owed) => owed.player === player);
  }

  players(): string[] {
    return [...new Set(this.#owed.map((owed) => owed.player))];
  }

  add(owed: Owed): void {
    this.#save([...this.#owed, owed]);
  }

  remove(id: string): void {
    this.#save(this.#owed.filter((owed) => owed.id !== id));
  }

  #save(owed: Owed[]): void {
    this.#owed = owed;
    if (!this.#path) return;
    const temporary = `${this.#path}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(owed, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, this.#path);
  }
}
