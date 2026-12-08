// Offline: a fake create stands in for the Messages API, a fake fetch for an OpenAI-compatible API, a fake binary for Codex.
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exampleSpec } from "swarmium-spec";
import { describe, expect, it, vi } from "vitest";

import { actionSchema, aiAgent, defaultModel, providerLabel, toolsFor, type Create } from "../src/agent.js";

const view = { round: 1, spec: exampleSpec, state: { positions: {}, lossTodayUsd: 0, stopped: false, claims: {}, notes: { plan: "buy BTC" } }, market: { mids: { BTC: 100, ETH: 10 }, block: 7 } };
const reply = (content: unknown[], stop_reason = "tool_use") => (async () => ({ content, stop_reason })) as unknown as Create;

describe("toolsFor", () => {
  it("gives each role only the actions the controls engine lets it do", () => {
    const names = (role: string) => toolsFor(exampleSpec, role).map((t) => t.name);
    expect(names("Scout")).toEqual(["note"]);
    expect(names("Executor")).toEqual(["order"]);
    expect(names("Risk")).toEqual(["note", "stop"]);
    expect(names("Unknown")).toEqual(["note"]);
  });

  it("limits orders to the spec markets, with strict schemas", () => {
    const [order] = toolsFor(exampleSpec, "Executor");
    expect(order.strict).toBe(true);
    expect((order.input_schema.properties as Record<string, { enum?: string[] }>).market.enum).toEqual(["BTC", "ETH"]);
  });
});

describe("aiAgent", () => {
  it("turns tool calls into actions and passes its text on", async () => {
    const said: string[] = [];
    const agent = aiAgent({ spec: exampleSpec, name: "exec-1", role: "Executor", onText: (t) => said.push(t), create: reply([
      { type: "text", text: "The plan says buy BTC." },
      { type: "tool_use", id: "t1", name: "order", input: { market: "BTC", side: "buy", sizeUsd: 500 } },
    ]) });
    expect(await agent(view)).toEqual([{ kind: "order", market: "BTC", side: "buy", sizeUsd: 500 }]);
    expect(said).toEqual(["The plan says buy BTC."]);
  });

  it("sends the view, the role tools, the skill and the fallback setting", async () => {
    let body: Record<string, unknown> = {};
    const create = (async (b: Record<string, unknown>) => ((body = b), { content: [], stop_reason: "end_turn" })) as unknown as Create;
    await aiAgent({ spec: exampleSpec, name: "scout-1", role: "Scout", skill: "Watch ETH first.", create })(view);
    expect(body.model).toBe("claude-opus-5-5");
    expect(body.fallbacks).toBe("default");
    expect(body.system).toContain("Watch ETH first.");
    expect((body.tools as { name: string }[]).map((t) => t.name)).toEqual(["note"]);
    expect(JSON.parse((body.messages as { content: string }[])[0].content)).toMatchObject({ round: 1, market: { mids: { BTC: 100 }, elysiumBlock: 7 }, state: { notes: { plan: "buy BTC" } } });

    await aiAgent({ spec: exampleSpec, name: "scout-1", role: "Scout", model: "claude-haiku-5-5", create })(view);
    expect(body.fallbacks).toBeUndefined();
  });

  it("uses an OpenRouter model id and no Anthropic fallback with OpenRouter, and needs OPENROUTER_API_KEY", async () => {
    let body: Record<string, unknown> = {};
    const create = (async (b: Record<string, unknown>) => ((body = b), { content: [], stop_reason: "end_turn" })) as unknown as Create;
    await aiAgent({ spec: exampleSpec, name: "plan-1", role: "Planner", provider: "openrouter", create })(view);
    expect(body.model).toBe("anthropic/claude-opus-5.5");
    expect(body.betas).toBeUndefined();

    vi.stubEnv("OPENROUTER_API_KEY", "");
    try {
      await expect(aiAgent({ spec: exampleSpec, name: "plan-1", role: "Planner", provider: "openrouter" })(view)).rejects.toThrow("Set OPENROUTER_API_KEY");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("no tool call = no action; a refusal is an error", async () => {
    expect(await aiAgent({ spec: exampleSpec, name: "risk-1", role: "Risk", create: reply([{ type: "text", text: "All fine." }], "end_turn") })(view)).toEqual([]);
    await expect(aiAgent({ spec: exampleSpec, name: "risk-1", role: "Risk", create: reply([], "refusal") })(view)).rejects.toThrow("The model did not answer this turn.");
  });
});

describe("other providers", () => {
  it("openai: sends Chat Completions with the role tools and turns tool calls into actions", async () => {
    vi.stubEnv("OPENAI_BASE_URL", "http://localhost:11434/v1/");
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    let url = "", init: RequestInit = {};
    vi.stubGlobal("fetch", async (u: string, i: RequestInit) => ((url = u), (init = i), new Response(JSON.stringify({
      choices: [{ finish_reason: "tool_calls", message: { content: "Buy per plan.", tool_calls: [{ function: { name: "order", arguments: '{"market":"BTC","side":"buy","sizeUsd":500,"kind":"stop"}' } }] } }],
    }))));
    try {
      const said: string[] = [];
      const actions = await aiAgent({ spec: exampleSpec, name: "exec-1", role: "Executor", provider: "openai", model: "llama-x", onText: (t) => said.push(t) })(view);
      expect(actions).toEqual([{ kind: "order", market: "BTC", side: "buy", sizeUsd: 500 }]); // an extra "kind" field cannot change the action
      expect(said).toEqual(["Buy per plan."]);
      expect(url).toBe("http://localhost:11434/v1/chat/completions");
      expect((init.headers as Record<string, string>).authorization).toBe("Bearer test-key");
      const body = JSON.parse(init.body as string);
      expect(body.model).toBe("llama-x");
      expect(body.tools.map((t: { function: { name: string } }) => t.function.name)).toEqual(["order"]);
      expect(providerLabel("openai", "llama-x")).toBe("llama-x · localhost:11434");

      vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: { message: "bad model" } }), { status: 404 }));
      await expect(aiAgent({ spec: exampleSpec, name: "exec-1", role: "Executor", provider: "openai", model: "x" })(view)).rejects.toThrow("The model API answered 404: bad model");
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
    expect(() => defaultModel("openai")).toThrow("Set --model with --provider openai");
  });

  it("codex: runs codex exec read-only with the action schema and reads its JSON answer", async () => {
    const bin = mkdtempSync(join(tmpdir(), "fake-codex-"));
    // The fake codex keeps its arguments and stdin, then answers like codex exec -o.
    writeFileSync(join(bin, "codex"), `#!/usr/bin/env node
const fs = require("node:fs"); const a = process.argv.slice(2);
fs.writeFileSync(${JSON.stringify(join(bin, "args.json"))}, JSON.stringify({ a, stdin: fs.readFileSync(0, "utf8"), schema: JSON.parse(fs.readFileSync(a[a.indexOf("--output-schema") + 1], "utf8")) }));
fs.writeFileSync(a[a.indexOf("-o") + 1], JSON.stringify({ say: "Risk is fine, a note only.", actions: [{ action: "note", key: "risk", value: "ok" }, "junk"] }));
`);
    chmodSync(join(bin, "codex"), 0o755);
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
    try {
      const said: string[] = [];
      const actions = await aiAgent({ spec: exampleSpec, name: "risk-1", role: "Risk", provider: "codex", onText: (t) => said.push(t) })(view);
      expect(actions).toEqual([{ kind: "note", key: "risk", value: "ok" }]);
      expect(said).toEqual(["Risk is fine, a note only."]);
      const got = JSON.parse(readFileSync(join(bin, "args.json"), "utf8"));
      expect(got.a.slice(0, 5)).toEqual(["exec", "--skip-git-repo-check", "--ephemeral", "-s", "read-only"]);
      expect(got.a).not.toContain("-m");
      expect(got.stdin).toContain("You are risk-1");
      expect(got.schema).toEqual(actionSchema(exampleSpec, "Risk"));
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("actionSchema is strict: each object lists all its fields as required and allows no others", () => {
    const s = actionSchema(exampleSpec, "Risk");
    const items = s.properties.actions.items.anyOf;
    expect(items.map((i) => i.properties.action.enum[0])).toEqual(["note", "stop"]);
    for (const i of items) expect([...i.required].sort()).toEqual(Object.keys(i.properties).sort());
    expect(items.every((i) => i.additionalProperties === false)).toBe(true);
  });
});
