import { appendFileSync, renameSync, statSync, truncateSync } from "node:fs";

export const MAX_LOG_BYTES = 20 * 1024 * 1024;

/**
 * Writes the audit log: always to standard output, and also to a file when one is given, so the
 * transcript outlives the container. A full file is kept once as "<file>.1", which bounds the space
 * it can take. The file comes first: if it cannot be written this throws, and nothing is done.
 */
export function auditLog(file?: string, maxBytes = MAX_LOG_BYTES, print: (line: string) => void = console.log) {
  return (entry: object): void => {
    const line = JSON.stringify(entry);
    if (file) {
      let size = statSync(file, { throwIfNoEntry: false })?.size ?? 0;
      if (size > 0 && size + Buffer.byteLength(line) + 1 > maxBytes) {
        renameSync(file, `${file}.1`);
        size = 0;
      }
      try {
        appendFileSync(file, `${line}\n`, { mode: 0o600 });
      } catch (error) {
        // A full disk can take half a line, which would spoil the next one too.
        if (statSync(file, { throwIfNoEntry: false })) truncateSync(file, size);
        throw error;
      }
    }
    print(line);
  };
}
