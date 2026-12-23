import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import * as z from "zod";
import { ActionError, type Action } from "./actions.ts";
import type { EventBus, GameEvent } from "./events.ts";

const MAX_BODY = 8 * 1024;
const MAX_STREAMS = 4;

export type AuditEntry = {
  time: string;
  action: string;
  input: unknown;
  outcome: "ok" | "refused" | "error";
  detail: string;
};

/** A line the gateway passed on to the session, so the log holds both sides of the conversation. */
export type HeardEntry = { time: string; heard: GameEvent["type"]; player: string; text: string; dropped?: true };

const digest = (text: string) => createHash("sha256").update(text).digest();

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new ActionError("request is too large");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw new ActionError("request is not valid JSON");
  }
}

function reply(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
}

export function createGateway(options: {
  token: string;
  actions: Record<string, Action>;
  bus: EventBus;
  audit: (entry: AuditEntry) => void;
}): Server {
  const { actions, bus, audit } = options;
  const expected = digest(`Bearer ${options.token}`);
  let streams = 0;

  const stream = (request: IncomingMessage, response: ServerResponse) => {
    if (streams >= MAX_STREAMS) return reply(response, 429, { error: "too many event streams" });
    streams++;
    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
    response.write(": connected\n\n");
    const send = (event: GameEvent) => response.write(`id: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`);
    const last = Number(request.headers["last-event-id"]);
    if (Number.isSafeInteger(last) && last > 0) bus.since(last).forEach(send);
    const unsubscribe = bus.subscribe(send);
    const heartbeat = setInterval(() => response.write(": ping\n\n"), 15_000);
    response.on("close", () => {
      streams--;
      clearInterval(heartbeat);
      unsubscribe();
    });
  };

  return createServer(async (request, response) => {
    const path = (request.url ?? "").split("?")[0]!;
    if (request.method === "GET" && path === "/healthz") return reply(response, 200, { ok: true });
    // Browsers have no business here, even with a token.
    if (request.headers.origin !== undefined) return reply(response, 403, { error: "forbidden" });
    if (!timingSafeEqual(digest(request.headers.authorization ?? ""), expected)) {
      return reply(response, 401, { error: "unauthorized" });
    }
    if (request.method === "GET" && path === "/v1/events") return stream(request, response);
    if (request.method === "GET" && path === "/v1/actions") {
      const list = Object.entries(actions).map(([name, action]) => ({
        name,
        description: action.description,
        inputSchema: z.toJSONSchema(action.input),
      }));
      return reply(response, 200, list);
    }
    const name = /^\/v1\/actions\/([a-z_]+)$/.exec(path)?.[1];
    if (request.method !== "POST" || !name || !Object.hasOwn(actions, name)) {
      return reply(response, 404, { error: "not found" });
    }

    let input: unknown;
    const finish = (outcome: AuditEntry["outcome"], status: number, detail: string) => {
      audit({ time: new Date().toISOString(), action: name, input, outcome, detail });
      reply(response, status, outcome === "ok" ? { result: detail } : { error: detail });
    };
    try {
      input = await readJson(request);
      finish("ok", 200, await actions[name]!.run(input));
    } catch (error) {
      if (error instanceof ActionError) return finish("refused", 422, error.message);
      console.error(`${name} failed:`, (error as Error).message);
      finish("error", 502, "the game server did not answer; the action may or may not have happened");
    }
  });
}
