// Offline: market data comes from a fixed read, agents are the built-in agents or a plugin.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { request, type Server } from "node:http";

import { builtinAgents } from "swarmium-runner";
import { exampleSpec, type Spec } from "swarmium-spec";
import { describe, expect, it } from "vitest";

import { Bot } from "../src/bot.js";
import { serve } from "../src/server.js";
import { buildAgents, parseEvery } from "../src/setup.js";

const read = async () => ({ mids: { BTC: 100, ETH: 10 }, block: 7 });
const dir = () => mkdtempSync(join(tmpdir(), "swarmium-agent-"));
const make = (journal = join(dir(), "swarm.jsonl"), spec: Spec = exampleSpec) => new Bot({ spec, agents: builtinAgents(spec), journal, everyMs: 0, read });
const tick = () => new Promise((r) => setTimeout(r, 10));
// fetch does not let you set Host, so this uses node:http.
const statusFor = (server: Server, host: string) => new Promise<number>((resolve, reject) => {
  request({ port: (server.address() as { port: number }).port, path: "/api/state", headers: { host } }, (res) => (res.resume(), resolve(res.statusCode ?? 0))).on("error", reject).end();
});

describe("Bot", () => {
  it("waits for the owner to approve an order, then continues from the journal after a restart", async () => {
    const journal = join(dir(), "swarm.jsonl");
    const bot = make(journal);
    const round = bot.runRound();
    while (!bot.snapshot().pending.length) await tick();
    const [p] = bot.snapshot().pending;
    expect(p.action).toMatchObject({ agent: "exec-1", kind: "order", market: "BTC", side: "buy" });
    expect(bot.log.map((e) => e.agent)).toEqual(["scout-1", "plan-1"]); // steps show before the round ends
    expect(Object.keys(bot.state.notes).length).toBeGreaterThan(0);
    expect(bot.answer(p.id, true)).toBe(true);
    expect(bot.answer(p.id, true)).toBe(false);
    await round;
    expect(bot.state.positions).toEqual({ BTC: 500 });
    expect(bot.market?.block).toBe(7);

    const again = make(journal);
    expect(again.round).toBe(1);
    expect(again.state.positions).toEqual({ BTC: 500 });
    expect(again.log).toHaveLength(bot.log.length);
  });

  it("an order without an answer is not approved", async () => {
    const bot = new Bot({ spec: exampleSpec, agents: builtinAgents(exampleSpec), journal: join(dir(), "j.jsonl"), everyMs: 0, read, approvalTimeoutMs: 20 });
    await bot.runRound();
    expect(bot.state.positions).toEqual({});
    expect(bot.log.some((e) => "decision" in e && e.decision.verdict === "approve" && !e.applied)).toBe(true);
  });

  it("the kill switch stops the swarm through the Risk agent, also while an order waits for approval", async () => {
    const bot = make();
    const round = bot.runRound();
    while (!bot.snapshot().pending.length) await tick();
    await bot.killSwitch();
    await round;
    expect(bot.snapshot().pending).toEqual([]);
    expect(bot.state.positions).toEqual({});
    expect(bot.state.stopped).toBe(true);
    expect(bot.log.find((e) => e.agent === "risk-1")).toMatchObject({ action: { kind: "stop", reason: "kill switch" }, applied: true });
    expect(await bot.runRound()).toBe(false);
    expect(bot.error).toMatch(/stopped/);
    const noRisk = make(undefined, { ...exampleSpec, agents: exampleSpec.agents.filter((a) => a.role !== "Risk") });
    expect(() => noRisk.killSwitch()).toThrow("Add a Risk agent");
  });

  it("shows which agent takes its turn and the market data of each round", async () => {
    const seen: (string | null)[] = [];
    let bot: Bot | undefined;
    const agents = Object.fromEntries(exampleSpec.agents.map((a) => [a.name, () => (seen.push(bot!.acting), [])]));
    bot = new Bot({ spec: exampleSpec, agents, journal: join(dir(), "j.jsonl"), everyMs: 0, read });
    await bot.runRound();
    expect(seen).toEqual(exampleSpec.agents.map((a) => a.name));
    expect(bot.snapshot()).toMatchObject({ acting: null, rounds: [{ round: 1, block: 7, mids: { BTC: 100 } }] });
  });

  it("a failed read is shown and the bot can run again", async () => {
    const bot = new Bot({ spec: exampleSpec, agents: builtinAgents(exampleSpec), journal: join(dir(), "j.jsonl"), everyMs: 0, read: async () => { throw new Error("Hyperliquid is down"); } });
    await bot.runRound();
    expect(bot.error).toBe("Hyperliquid is down");
    expect(bot.busy).toBe(false);
  });
});

describe("setup", () => {
  it("parses --every", () => {
    expect(parseEvery("30s")).toBe(30_000);
    expect(parseEvery("5m")).toBe(300_000);
    expect(parseEvery("0")).toBe(0);
    expect(() => parseEvery("1s")).toThrow();
    expect(() => parseEvery("soon")).toThrow();
  });

  it("uses skills next to the spec and lets a plugin replace an agent", async () => {
    const d = dir();
    writeFileSync(join(d, "agents.mjs"), "export default { 'exec-1': () => [] };");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(d, "skills"));
    writeFileSync(join(d, "skills", "scout-1.md"), "Watch ETH first.");
    const { modes } = await buildAgents({ spec: exampleSpec, dir: d, plugin: join(d, "agents.mjs") });
    expect(modes).toEqual({ "scout-1": "AI · claude-opus-5-5 · skill", "plan-1": "AI · claude-opus-5-5", "exec-1": "Plugin", "risk-1": "AI · claude-opus-5-5" });
    expect((await buildAgents({ spec: exampleSpec, dir: d, provider: "openrouter" })).modes["plan-1"]).toBe("AI · anthropic/claude-opus-5.5 · OpenRouter");
    writeFileSync(join(d, "bad.mjs"), "export default { ghost: () => [] };");
    await expect(buildAgents({ spec: exampleSpec, dir: d, plugin: join(d, "bad.mjs") })).rejects.toThrow("no agent with that name");
  });
});

describe("server", () => {
  it("serves its own page and refuses other hosts and other origins", async () => {
    const server = await serve(make(), { host: "127.0.0.1", port: 0 });
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      expect((await fetch(`${base}/api/state`)).status).toBe(200);
      expect((await fetch(base)).headers.get("content-type")).toContain("text/html");
      expect((await fetch(`${base}/fonts/newsreader.woff2`)).headers.get("content-type")).toBe("font/woff2");
      expect((await fetch(`${base}/fonts/../src/cli.ts`)).status).toBe(404);
      expect(await statusFor(server, "evil.example")).toBe(403); // a page that points its own domain at 127.0.0.1
      expect((await fetch(`${base}/api/pause`, { method: "POST", headers: { origin: "https://evil.example" } })).status).toBe(403);
      expect((await fetch(`${base}/api/pause`, { method: "POST", headers: { origin: base } })).status).toBe(200);
      expect((await fetch(`${base}/api/approve`, { method: "POST", body: JSON.stringify({ id: "x", ok: true }) })).status).toBe(404);
      expect((await fetch(`${base}/api/start`, { method: "POST" })).status).toBe(400); // no --every
    } finally {
      server.close();
    }
  });
});
