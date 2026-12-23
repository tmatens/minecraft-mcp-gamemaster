import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import * as z from "zod";

export const MAX_NOTES = 50;
export const MAX_NOTE_LENGTH = 300;

const stored = z.array(z.strictObject({ id: z.int().min(1), time: z.string(), text: z.string().max(MAX_NOTE_LENGTH) }));
export type Note = z.infer<typeof stored>[number];

/**
 * The character's own reminders, kept between sessions. The size is capped,
 * so the file cannot grow without end whatever the model is talked into.
 */
export class NotesStore {
  readonly #path: string;
  #notes: Note[];

  constructor(path: string) {
    this.#path = path;
    this.#notes = existsSync(path) ? stored.max(MAX_NOTES).parse(JSON.parse(readFileSync(path, "utf8"))) : [];
  }

  list(): readonly Note[] {
    return this.#notes;
  }

  /** Returns the new note, or undefined when the store is full. */
  add(text: string): Note | undefined {
    if (this.#notes.length >= MAX_NOTES) return undefined;
    const note = { id: Math.max(0, ...this.#notes.map((n) => n.id)) + 1, time: new Date().toISOString(), text };
    this.#save([...this.#notes, note]);
    return note;
  }

  remove(id: number): boolean {
    const rest = this.#notes.filter((note) => note.id !== id);
    if (rest.length === this.#notes.length) return false;
    this.#save(rest);
    return true;
  }

  // Written beside the file and renamed, so a crash cannot leave half a file.
  #save(notes: Note[]): void {
    const temporary = `${this.#path}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(notes, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, this.#path);
    this.#notes = notes;
  }
}
