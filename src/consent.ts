import type { Menus } from "./menu.ts";

/** How long a yes counts, and how far back a player's own chat does. */
const VALID_MS = 2 * 60_000;
const CHAT_MS = 60_000;
const YES = "Yes";
const NO = "No, thanks";

/**
 * A yes that only the player concerned can give, by clicking a button on their own screen. The
 * question comes from the config or from the gateway and never from the model, a yes is for exactly
 * what was asked, and it counts once.
 */
export class Consent {
  readonly #menus: Pick<Menus, "show">;
  readonly #words: { nicknames?: Record<string, string[]>; gather_words?: string[] };
  readonly #given = new Map<string, number>();
  readonly #chat = new Map<string, { text: string; at: number }[]>();

  /** Nicknames and gather words come from the config. */
  constructor(menus: Pick<Menus, "show">, words: { nicknames?: Record<string, string[]>; gather_words?: string[] } = {}) {
    this.#words = words;
    this.#menus = menus;
  }

  /** Remembers what a player typed, for a short while. */
  note(player: string, text: string, now = Date.now()): void {
    const recent = (this.#chat.get(player) ?? []).filter(({ at }) => now - at < CHAT_MS).slice(-9);
    this.#chat.set(player, [...recent, { text: text.toLowerCase(), at: now }]);
  }

  /** Whether a player just asked to go to another one: by name, by nickname or with a gather word. */
  named(player: string, other: string, now = Date.now()): boolean {
    const nicknames = this.#words.nicknames ?? {};
    const words = [other, ...(Object.hasOwn(nicknames, other) ? nicknames[other]! : []), ...(this.#words.gather_words ?? [])];
    // Config allows letters, digits, spaces, - and _ in these, so none of them means anything in a pattern.
    const word = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${words.join("|").toLowerCase()})(?![\\p{L}\\p{N}_])`, "u");
    return (this.#chat.get(player) ?? []).some(({ text, at }) => now - at < CHAT_MS && word.test(text));
  }

  has(player: string, what: string, now = Date.now()): boolean {
    return now - (this.#given.get(`${player} ${what}`) ?? -Infinity) < VALID_MS;
  }

  use(player: string, what: string): void {
    this.#given.delete(`${player} ${what}`);
  }

  /** Opens the question on the player's screen. Returns false when the game refuses. */
  async ask(player: string, what: string, title: string, question: string): Promise<boolean> {
    return this.#menus.show(player, title, question, [YES, NO], (pick) => {
      if (pick === 0) this.#given.set(`${player} ${what}`, Date.now());
      return pick === 0 ? `clicked Yes to "${question}"; you can do it now` : `clicked No to "${question}"; do not do it`;
    });
  }
}
