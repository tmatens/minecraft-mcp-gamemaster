#!/usr/bin/env node
// Prints the audit log as a transcript: gamemaster-transcript [audit-file]. Without a file it reads standard input.
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { readableLine } from "./readable.ts";

const path = process.argv[2];
for await (const line of createInterface({ input: path ? createReadStream(path) : process.stdin })) {
  const readable = readableLine(line);
  if (readable) console.log(readable);
}
