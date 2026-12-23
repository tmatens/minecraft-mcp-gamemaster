/** Turns one line of the audit log into a line a person can read. Lines that are not audit entries give undefined. */
export function readableLine(line: string): string | undefined {
  let entry: Record<string, unknown>;
  try {
    entry = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof entry !== "object" || entry === null || typeof entry["time"] !== "string") return undefined;
  // The log is read in a terminal, and part of it was written by a model or typed by a player.
  const plain = (value: unknown) => String(value ?? "").replace(/\p{C}/gu, " ");
  const time = plain(entry["time"]).slice(0, 19).replace("T", " ");

  if (typeof entry["heard"] === "string") {
    const who = plain(entry["player"]);
    const dropped = entry["dropped"] ? "  (over the limit, not passed on)" : "";
    if (entry["heard"] === "chat") return `${time}  ${who}: ${plain(entry["text"])}${dropped}`;
    return `${time}  * ${[who, plain(entry["text"])].filter(Boolean).join(" ")}${dropped}`;
  }
  if (typeof entry["action"] !== "string") return undefined;
  const input = (typeof entry["input"] === "object" && entry["input"]) || {};
  const said = entry["action"] === "say";
  const { text, to, ...other } = input as Record<string, unknown>;
  const rest = said ? other : (input as Record<string, unknown>);
  const outcome = entry["outcome"] === "ok" ? "" : `  (${plain(entry["outcome"])}: ${plain(entry["detail"])})`;
  if (said) {
    return `${time}  CHARACTER${to ? ` to ${plain(to)}` : ""}: ${plain(text)}${outcome}`;
  }
  const details = Object.keys(rest).length > 0 ? ` ${plain(JSON.stringify(rest))}` : "";
  const result = entry["outcome"] === "ok" ? `  -> ${plain(entry["detail"])}` : outcome;
  return `${time}  [CHARACTER ${plain(entry["action"])}${details}]${result}`;
}
