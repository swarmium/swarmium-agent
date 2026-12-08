import Anthropic from "@anthropic-ai/sdk";
import type { AgentFn, Intent } from "swarmium-runner";
import { PERMISSIONS, type Spec } from "swarmium-spec";

type Params = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
type Message = Anthropic.Beta.Messages.BetaMessage;
type Tool = Anthropic.Beta.Messages.BetaTool;
/** One Messages API call. Tests pass a fake. */
export type Create = (body: Params) => Promise<Message>;

export const DEFAULT_MODEL = "claude-opus-5-5";
/** OpenRouter takes the Messages API format at this URL. It names models <maker>/<model>. */
export const OPENROUTER = { baseURL: "https://openrouter.ai/api", model: "anthropic/claude-opus-5.5" };
export type Provider = "anthropic" | "openrouter";
// Models that take server-side fallbacks: a declined turn runs again on the model Anthropic picks for that case.
const FALLBACK = /^claude-(fable-5|opus-5|sonnet-5-5)/;

const ROLE: Record<string, string> = {
  Scout: "Read the market data and write short notes that the other agents can use.",
  Planner: "Read the notes and write one note with the key plan: the market, the side, the size in USD and why.",
  Executor: "Send orders that follow the plan note. Keep each order inside the controls.",
  Risk: "Watch the positions and the loss today. Stop the swarm when the risk is too high. You can also write notes.",
};

const strict = (name: string, description: string, properties: Record<string, unknown>): Tool => ({
  name,
  description,
  strict: true,
  input_schema: { type: "object", properties, required: Object.keys(properties), additionalProperties: false },
});

/** The tools for a role: only the actions that the controls engine lets that role do. */
export function toolsFor(spec: Spec, role: string): Tool[] {
  const all: Record<string, Tool> = {
    note: strict("note", "Write a note to the shared state. All agents read the notes in this round and in later rounds. A note with the same key replaces the old note.", { key: { type: "string" }, value: { type: "string" } }),
    order: strict("order", "Send an order. The controls engine checks it first. It runs in dry run: the swarm records it and does not send it.", {
      market: { type: "string", enum: spec.controls.markets },
      side: { type: "string", enum: ["buy", "sell"] },
      sizeUsd: { type: "number", description: "Size in USD, larger than 0." },
    }),
    stop: strict("stop", "Stop the whole swarm. After a stop, no agent can act until the owner starts a new journal.", { reason: { type: "string" } }),
  };
  return (PERMISSIONS[role] ?? ["note"]).map((k) => all[k]);
}

export type AiAgentOptions = {
  spec: Spec;
  name: string;
  role: string;
  model?: string;
  /** "openrouter" sends the requests to OpenRouter with OPENROUTER_API_KEY. Default "anthropic". */
  provider?: Provider;
  /** Extra instructions for this agent, for example from skills/<name>.md. */
  skill?: string;
  /** What the agent says next to its actions, for the web UI. */
  onText?: (text: string) => void;
  create?: Create;
};

function client(provider: Provider = "anthropic") {
  if (provider === "anthropic") return new Anthropic();
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error("Set OPENROUTER_API_KEY to use OpenRouter.");
  // authToken: null, so a Claude credential in the environment never goes to OpenRouter.
  return new Anthropic({ baseURL: OPENROUTER.baseURL, apiKey, authToken: null });
}

/**
 * An agent that asks Claude once per round. It sees the round, live market data, the shared state and the controls,
 * and acts only through the tools of its role. Each action then goes through the controls engine in the runner.
 */
export function aiAgent(o: AiAgentOptions): AgentFn {
  const model = o.model ?? (o.provider === "openrouter" ? OPENROUTER.model : DEFAULT_MODEL);
  const tools = toolsFor(o.spec, o.role);
  const system = [
    `You are ${o.name}, the ${o.role} agent of the swarm "${o.spec.name}" on Swarmium. Each round you get live market data and the shared state of the swarm.`,
    `Your job: ${ROLE[o.role] ?? "Write notes that help the swarm."}`,
    "Act only with your tools. A controls engine checks each action: allowed markets, max position, daily loss limit, one agent per market per round, approval and the kill switch. Orders run in dry run.",
    'In the controls, "killSwitch": true means that a Risk agent can stop the swarm. It does not mean that the swarm is stopped. A stopped swarm does not ask you to act.',
    "Act only when the data gives you a reason. When no action is necessary, use no tool. Write one or two short sentences about what you do and why.",
    o.skill?.trim() ? `Instructions from the owner of the swarm:\n${o.skill.trim()}` : "",
  ].filter(Boolean).join("\n\n");
  let create = o.create;

  return async ({ round, spec, state, market }) => {
    create ??= ((client) => (body: Params) => client.beta.messages.create(body))(client(o.provider)); // made on first use, so demo runs need no credentials
    const res = await create({
      model,
      max_tokens: 16000,
      output_config: { effort: "medium" },
      ...(FALLBACK.test(model) ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
      system,
      tools,
      messages: [{
        role: "user",
        content: JSON.stringify({ round, you: { name: o.name, role: o.role }, market: { mids: market.mids, elysiumBlock: market.block }, state: { positions: state.positions, lossTodayUsd: state.lossTodayUsd, notes: state.notes }, controls: spec.controls, agents: spec.agents }),
      }],
    });
    if (res.stop_reason === "refusal") throw new Error("The model did not answer this turn.");
    const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join(" ").trim();
    if (text) o.onText?.(text);
    return res.content.flatMap((b) => (b.type === "tool_use" ? [{ kind: b.name, ...(b.input as object) } as Intent] : []));
  };
}
