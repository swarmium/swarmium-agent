// Offline: a fake create stands in for the Messages API.
import { exampleSpec } from "swarmium-spec";
import { describe, expect, it, vi } from "vitest";

import { aiAgent, toolsFor, type Create } from "../src/agent.js";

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
