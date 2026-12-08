import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import type { Bot } from "./bot.js";

const page = () => readFileSync(new URL("../public/index.html", import.meta.url));
const FONTS = ["/fonts/host-grotesk.woff2", "/fonts/newsreader.woff2"];

const json = (res: ServerResponse, code: number, body: unknown) => {
  res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
};

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  let text = "";
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 10_000) throw new Error("The request is too large.");
  }
  const v = text ? JSON.parse(text) : {};
  return v && typeof v === "object" ? v : {};
}

/**
 * The web UI and its API. With a local host, the server answers only requests for that host, so a web page that
 * points its own domain at 127.0.0.1 cannot read or control swarmium-agent. POST requests from another origin are refused.
 */
export function serve(bot: Bot, o: { host: string; port: number }): Promise<Server> {
  const open = o.host === "0.0.0.0" || o.host === "::";
  const server = createServer(async (req, res) => {
    const port = (server.address() as { port: number }).port;
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`, `${o.host}:${port}`, `[::1]:${port}`];
    if (!open && !hosts.includes(req.headers.host ?? "")) return json(res, 403, { error: "Open swarmium-agent at its local address." });
    if (req.method === "POST" && req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) return json(res, 403, { error: "swarmium-agent accepts requests from its own page only." });

    const url = new URL(req.url ?? "/", "http://bot");
    try {
      if (req.method === "GET" && url.pathname === "/") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        return res.end(page());
      }
      if (req.method === "GET" && FONTS.includes(url.pathname)) {
        res.writeHead(200, { "content-type": "font/woff2", "cache-control": "public, max-age=604800" });
        return res.end(readFileSync(new URL(`../public${url.pathname}`, import.meta.url)));
      }
      if (req.method === "GET" && url.pathname === "/api/state") return json(res, 200, bot.snapshot());
      if (req.method === "GET" && url.pathname === "/api/events") {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
        const send = () => res.write(`data: ${JSON.stringify(bot.snapshot())}\n\n`);
        send();
        const off = bot.onChange(send);
        return req.on("close", off);
      }
      if (req.method === "POST") {
        const b = await body(req);
        if (url.pathname === "/api/run") return bot.busy ? json(res, 409, { error: "A round is running. Wait for it to end." }) : (void bot.runRound(), json(res, 200, { ok: true }));
        if (url.pathname === "/api/start") return bot.start(), json(res, 200, { ok: true });
        if (url.pathname === "/api/pause") return bot.pause(), json(res, 200, { ok: true });
        if (url.pathname === "/api/kill") return void bot.killSwitch(), json(res, 200, { ok: true });
        if (url.pathname === "/api/approve") {
          if (typeof b.id !== "string" || typeof b.ok !== "boolean") return json(res, 400, { error: "Send an id and ok." });
          return bot.answer(b.id, b.ok) ? json(res, 200, { ok: true }) : json(res, 404, { error: "This approval is closed." });
        }
      }
      json(res, 404, { error: "Not found." });
    } catch (e) {
      json(res, 400, { error: e instanceof Error ? e.message : String(e) });
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(o.port, o.host, () => resolve(server));
  });
}
