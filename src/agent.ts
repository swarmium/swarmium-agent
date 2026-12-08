import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
/** Any API that takes the OpenAI Chat Completions format: OpenAI, Gemini, DeepSeek, Groq, xAI, Mistral, Ollama, LM Studio, vLLM. */
export const OPENAI = { baseURL: "https://api.openai.com/v1" };
export const PROVIDERS = ["anthropic", "openrouter", "openai", "codex"] as const;
export type Provider = (typeof PROVIDERS)[number];

/** The model when --model is not set. OpenAI-compatible APIs have no common model. Codex uses the model of its own settings. */
export function defaultModel(p: Provider): string | undefined {
  if (p === "openai") throw new Error("Set --model with --provider openai: the model id of your API.");
  return p === "anthropic" ? DEFAULT_MODEL : p === "openrouter" ? OPENROUTER.model : undefined;
}

const openaiBase = () => (process.env.OPENAI_BASE_URL || OPENAI.baseURL).replace(/\/+$/, "");

/** A short name for the web UI and the output, for example "gpt-x · api.openai.com". */
export function providerLabel(p: Provider, model?: string): string {
  if (p === "codex") return `Codex${model ? ` · ${model}` : ""}`;
  if (p === "openrouter") return `${model} · OpenRouter`;
  if (p === "anthropic") return `${model}`;
  try {
    return `${model} · ${new URL(openaiBase()).host}`;
  } catch {
    throw new Error("Set OPENAI_BASE_URL to the URL of an OpenAI-compatible API, for example http://localhost:11434/v1.");
  }
}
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

/** The tools of a role as one JSON Schema, for a model that answers in JSON instead of tool calls (Codex). */
export function actionSchema(spec: Spec, role: string) {
  return {
    type: "object",
    additionalProperties: false,
    required: ["say", "actions"],
    properties: {
      say: { type: "string" },
      actions: {
        type: "array",
        items: {
          anyOf: toolsFor(spec, role).map((t) => ({
            type: "object",
            additionalProperties: false,
            required: ["action", ...(t.input_schema.required ?? [])],
            properties: { action: { type: "string", enum: [t.name] }, ...(t.input_schema.properties as object) },
          })),
        },
      },
    },
  };
}

export type AiAgentOptions = {
  spec: Spec;
  name: string;
  role: string;
  model?: string;
  /**
   * anthropic: the Claude API (default). openrouter: OPENROUTER_API_KEY.
   * openai: an OpenAI-compatible API at OPENAI_BASE_URL, with OPENAI_API_KEY. codex: the Codex CLI and its sign-in.
   */
  provider?: Provider;
  /** Extra instructions for this agent, for example from skills/<name>.md. */
  skill?: string;
  /** What the agent says next to its actions, for the web UI. */
  onText?: (text: string) => void;
  create?: Create;
};

type Turn = { text: string; actions: Intent[] };
type Ask = (user: string) => Promise<Turn>;
// The input goes first, so a model cannot change the kind of an action with an extra field.
const intent = (kind: string, input: unknown): Intent => ({ ...(input as object), kind }) as Intent;

function client(provider: Provider) {
  if (provider === "anthropic") return new Anthropic();
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error("Set OPENROUTER_API_KEY to use OpenRouter.");
  // authToken: null, so a Claude credential in the environment never goes to OpenRouter.
  return new Anthropic({ baseURL: OPENROUTER.baseURL, apiKey, authToken: null });
}

function claude(o: AiAgentOptions, model: string, system: string, tools: Tool[]): Ask {
  const create = o.create ?? ((c) => (body: Params) => c.beta.messages.create(body))(client(o.provider ?? "anthropic"));
  return async (user) => {
    const res = await create({
      model,
      max_tokens: 16000,
      output_config: { effort: "medium" },
      ...(FALLBACK.test(model) ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
      system,
      tools,
      messages: [{ role: "user", content: user }],
    });
    if (res.stop_reason === "refusal") throw new Error("The model did not answer this turn.");
    return {
      text: res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join(" ").trim(),
      actions: res.content.flatMap((b) => (b.type === "tool_use" ? [intent(b.name, b.input)] : [])),
    };
  };
}

type ChatReply = { choices?: { message?: { content?: unknown; tool_calls?: { function: { name: string; arguments?: string } }[] }; finish_reason?: string }[]; error?: { message?: string } };

function chat(model: string, system: string, tools: Tool[]): Ask {
  const key = process.env.OPENAI_API_KEY; // local servers such as Ollama need no key
  return async (user) => {
    const res = await fetch(`${openaiBase()}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({
        model,
        messages: [{ role: "system", content: system }, { role: "user", content: user }],
        tools: tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.input_schema } })),
      }),
      signal: AbortSignal.timeout(300_000),
    });
    const body = (await res.json().catch(() => ({}))) as ChatReply;
    if (!res.ok) throw new Error(`The model API answered ${res.status}: ${body.error?.message ?? res.statusText}`.slice(0, 300));
    const choice = body.choices?.[0];
    if (!choice?.message || choice.finish_reason === "content_filter") throw new Error("The model did not answer this turn.");
    const actions = (choice.message.tool_calls ?? []).map((c) => {
      try {
        return intent(c.function.name, JSON.parse(c.function.arguments || "{}"));
      } catch {
        throw new Error(`The model sent input for ${c.function.name} that is not JSON.`);
      }
    });
    return { text: typeof choice.message.content === "string" ? choice.message.content.trim() : "", actions };
  };
}

function run(cmd: string, args: string[], input: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["pipe", "ignore", "pipe"], timeout: 600_000 });
    let err = "";
    p.stderr.on("data", (d: Buffer) => (err = (err + d.toString()).slice(-4000)));
    p.on("error", (e: NodeJS.ErrnoException) => reject(e.code === "ENOENT" ? new Error("Install the Codex CLI and sign in: npm install -g @openai/codex, then codex login.") : e));
    p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`Codex stopped with code ${code}: ${err.trim().split("\n").slice(-2).join(" ").slice(0, 300)}`))));
    p.stdin.end(input);
  });
}

function codex(spec: Spec, role: string, model: string | undefined, system: string): Ask {
  const schema = JSON.stringify(actionSchema(spec, role));
  const rules = 'Your tools are the actions in the JSON schema. Answer in that schema only. Put each action in "actions", and use an empty list when no action is necessary. Put your one or two sentences in "say". Use only the data in this message. Do not run commands and do not read files.';
  return async (user) => {
    const dir = await mkdtemp(join(tmpdir(), "swarmium-codex-"));
    try {
      await writeFile(join(dir, "schema.json"), schema);
      // Read-only sandbox in an empty folder: Codex cannot change files, and it sees none of yours.
      const args = ["exec", "--skip-git-repo-check", "--ephemeral", "-s", "read-only", "-C", dir, "--output-schema", join(dir, "schema.json"), "-o", join(dir, "out.json"), ...(model ? ["-m", model] : []), "-"];
      await run("codex", args, `${system}\n\n${rules}\n\n${user}`);
      let out: { say?: unknown; actions?: unknown };
      try {
        out = JSON.parse(await readFile(join(dir, "out.json"), "utf8"));
      } catch {
        throw new Error("Codex did not answer in JSON.");
      }
      const list = Array.isArray(out.actions) ? (out.actions as Record<string, unknown>[]).filter((a) => a && typeof a === "object") : [];
      return { text: typeof out.say === "string" ? out.say.trim() : "", actions: list.map(({ action, ...rest }) => intent(String(action), rest)) };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
}

/**
 * An agent that asks a model once per round: Claude, a model on OpenRouter, any OpenAI-compatible API or Codex. It sees the round, live market data, the shared state and the controls,
 * and acts only through the tools of its role. Each action then goes through the controls engine in the runner.
 */
export function aiAgent(o: AiAgentOptions): AgentFn {
  const provider = o.provider ?? "anthropic";
  const model = o.model ?? defaultModel(provider);
  const tools = toolsFor(o.spec, o.role);
  const system = [
    `You are ${o.name}, the ${o.role} agent of the swarm "${o.spec.name}" on Swarmium. Each round you get live market data and the shared state of the swarm.`,
    `Your job: ${ROLE[o.role] ?? "Write notes that help the swarm."}`,
    "Act only with your tools. A controls engine checks each action: allowed markets, max position, daily loss limit, one agent per market per round, approval and the kill switch. Orders run in dry run.",
    'In the controls, "killSwitch": true means that a Risk agent can stop the swarm. It does not mean that the swarm is stopped. A stopped swarm does not ask you to act.',
    "Act only when the data gives you a reason. When no action is necessary, use no tool. Write one or two short sentences about what you do and why.",
    o.skill?.trim() ? `Instructions from the owner of the swarm:\n${o.skill.trim()}` : "",
  ].filter(Boolean).join("\n\n");
  let ask: Ask | undefined;

  return async ({ round, spec, state, market }) => {
    // Made on first use, so built-in runs need no credentials.
    ask ??= provider === "codex" ? codex(o.spec, o.role, model, system) : provider === "openai" ? chat(model!, system, tools) : claude(o, model!, system, tools);
    const turn = await ask(JSON.stringify({ round, you: { name: o.name, role: o.role }, market: { mids: market.mids, elysiumBlock: market.block }, state: { positions: state.positions, lossTodayUsd: state.lossTodayUsd, notes: state.notes }, controls: spec.controls, agents: spec.agents }));
    if (turn.text) o.onText?.(turn.text);
    return turn.actions;
  };
}
