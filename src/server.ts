import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import * as z from "zod";
import { ActionError, type Action } from "./actions.ts";
import { type Absence, PROBLEMS, type Problem } from "./attendance.ts";
import type { EventBus, GameEvent } from "./events.ts";

const MAX_BODY = 8 * 1024;
const MAX_STREAMS = 4;

export type AuditEntry = {
  time: string;
  action: string;
  input: unknown;
  /** "asked" is written before the action runs, so the log shows what was started even if nothing comes back. */
  outcome: "asked" | "ok" | "refused" | "error";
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
  /** Told when the session reports a problem, or that it is over. */
  onStatus?: (problem: Problem | undefined) => void;
  /** Told when a session starts listening. */
  onConnect?: () => void;
  /** Runs before the actions are listed, to find out which of them can work now. */
  beforeList?: () => Promise<void>;
  /** What the gateway has noticed, for whatever keeps the session running. */
  status?: (askPlaying: boolean) => Promise<{ absent: Absence | null; playing?: boolean }>;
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
    options.onConnect?.();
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
      // Without an answer from the game, the list goes by what was known before.
      await options.beforeList?.().catch((error: Error) => console.error("cannot check what the server has:", error.message));
      const list = Object.entries(actions).flatMap(([name, action]) => {
        const shown = action.shown ? action.shown() : action;
        return shown ? [{ name, description: shown.description, inputSchema: z.toJSONSchema(shown.input), annotations: action.annotations }] : [];
      });
      return reply(response, 200, list);
    }
    if (request.method === "GET" && path === "/v1/status" && options.status) {
      const askPlaying = (request.url ?? "").endsWith("?playing");
      return options.status(askPlaying).then(
        (status) => reply(response, 200, status),
        () => reply(response, 502, { error: "the game server did not answer" }),
      );
    }
    if (request.method === "POST" && path === "/v1/status") {
      const status = z.strictObject({ state: z.enum(["ok", ...PROBLEMS]) }).safeParse(await readJson(request).catch(() => undefined));
      if (!status.success) return reply(response, 422, { error: `state is one of: ok, ${PROBLEMS.join(", ")}` });
      const { state } = status.data;
      options.onStatus?.(state === "ok" ? undefined : state);
      return reply(response, 200, { result: "noted" });
    }
    const name = /^\/v1\/actions\/([a-z_]+)$/.exec(path)?.[1];
    const write = (entry: AuditEntry): boolean => {
      try {
        audit(entry);
        return true;
      } catch (error) {
        console.error("cannot write the audit log:", (error as Error).message);
        return false;
      }
    };
    if (request.method !== "POST" || !name || !Object.hasOwn(actions, name)) {
      // Somebody with the token asking for an action that does not exist is worth a line.
      const asked = `${request.method} ${path}`.replace(/[^\x20-\x7e]/g, "?").slice(0, 80);
      write({ time: new Date().toISOString(), action: asked, input: undefined, outcome: "refused", detail: "no such action" });
      return reply(response, 404, { error: "not found" });
    }

    let input: unknown;
    const finish = (outcome: AuditEntry["outcome"], status: number, detail: string) => {
      write({ time: new Date().toISOString(), action: name, input, outcome, detail });
      reply(response, status, outcome === "ok" ? { result: detail } : { error: detail });
    };
    try {
      input = await readJson(request);
      // Nothing happens in the game unless it can be written down first.
      if (!write({ time: new Date().toISOString(), action: name, input, outcome: "asked", detail: "" })) {
        return reply(response, 503, { error: "the audit log cannot be written, so nothing was done" });
      }
      finish("ok", 200, await actions[name]!.run(input));
    } catch (error) {
      if (error instanceof ActionError) return finish("refused", 422, error.message);
      console.error(`${name} failed:`, (error as Error).message);
      finish("error", 502, "the game server did not answer; the action may or may not have happened");
    }
  });
}
