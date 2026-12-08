#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { assertSpec } from "swarmium-spec";

import { DEFAULT_MODEL, defaultModel, OPENAI, OPENROUTER, PROVIDERS, providerLabel, type Provider } from "./agent.js";
import { Bot } from "./bot.js";
import { VERSION } from "./index.js";
import { serve } from "./server.js";
import { buildAgents, parseEvery, specDir } from "./setup.js";

const HELP = `swarmium-agent ${VERSION}: run an AI agent swarm on this machine and control it from the browser.

  swarmium-agent <spec.json> [--every 5m] [--start] [--journal swarm.jsonl] [--port 3310]

  --every TIME     Time between rounds: 30s, 5m, 1h. 0 = only when you click Run round. Default 5m.
  --start          Start the schedule when swarmium-agent starts (for a service). Without it, click Start in the browser.
  --journal FILE   JSONL journal. swarmium-agent continues from it after a restart. Default swarm.jsonl.
  --provider NAME  Where the AI agents get their model: anthropic, openrouter, openai or codex.
                   Default openrouter when OPENROUTER_API_KEY is set, otherwise anthropic.
  --model ID       Model for the AI agents. Default ${DEFAULT_MODEL} on anthropic, ${OPENROUTER.model} on openrouter,
                   the Codex setting on codex. Necessary on openai.
  --builtin        Use the built-in agents instead of a model. No credentials needed.
  --plugin FILE    JS module that exports agent name -> function. Those agents replace the built-in ones.
  --port N         Default 3310.
  --host HOST      Default 127.0.0.1. Another host lets other machines control swarmium-agent.

Providers:
  anthropic   The Claude API. Run "ant auth login" or set ANTHROPIC_API_KEY.
  openrouter  Set OPENROUTER_API_KEY. --model takes an OpenRouter model id.
  openai      Any OpenAI-compatible API: OpenAI, Gemini, DeepSeek, Groq, xAI, Mistral, Ollama, LM Studio, vLLM.
              Set OPENAI_BASE_URL (default ${OPENAI.baseURL}) and OPENAI_API_KEY (not for a local server).
  codex       The Codex CLI on this machine, with its own sign-in ("codex login").
Set ELYSIUM_RPC_URL to read Elysium through your own RPC first. The public RPCs stay as fallback.
Put extra instructions for an agent in skills/<agent name>.md next to the spec.
Orders run in dry run: swarmium-agent records them and never sends them.`;

async function main() {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      every: { type: "string" }, start: { type: "boolean" }, journal: { type: "string" }, model: { type: "string" }, provider: { type: "string" },
      builtin: { type: "boolean" }, demo: { type: "boolean" }, plugin: { type: "string" }, port: { type: "string" }, host: { type: "string" },
      help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "v" },
    },
  });
  if (v.version) return void process.stdout.write(`${VERSION}\n`);
  if (v.help || !positionals[0]) {
    process.stdout.write(`${HELP}\n`);
    process.exitCode = v.help ? 0 : 1;
    return;
  }
  const port = Number(v.port ?? 3310);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Set --port to a port number.");
  const host = v.host ?? "127.0.0.1";
  const everyMs = parseEvery(v.every ?? "5m");

  let text: string;
  try {
    text = readFileSync(positionals[0], "utf8");
  } catch (e) {
    throw new Error(`Cannot read ${positionals[0]}: ${e instanceof Error ? e.message : String(e)}`);
  }
  const spec = assertSpec(JSON.parse(text));
  const provider = (v.provider ?? (process.env.OPENROUTER_API_KEY ? "openrouter" : "anthropic")) as Provider;
  if (!PROVIDERS.includes(provider)) throw new Error(`Set --provider to ${PROVIDERS.join(", ")}.`);
  const builtin = Boolean(v.builtin || v.demo); // --demo: old name, kept for v0.2.0 commands
  const model = builtin ? undefined : (v.model ?? defaultModel(provider));
  const rpc = process.env.ELYSIUM_RPC_URL || undefined; // holds a key: never print it
  let bot: Bot | undefined;
  const { agents, modes } = await buildAgents({ spec, dir: specDir(positionals[0]), builtin, model, provider, plugin: v.plugin, onText: (a, t) => bot?.think(a, t) });
  bot = new Bot({ spec, agents, modes, journal: v.journal ?? "swarm.jsonl", everyMs, rpc });

  const server = await serve(bot, { host, port });
  const at = server.address() as { port: number };
  process.stdout.write(`swarmium-agent ${VERSION}: ${spec.name}, ${spec.agents.length} agents, ${builtin ? "built-in agents" : `AI agents on ${providerLabel(provider, model)}`}.\n`);
  process.stdout.write(`Elysium reads: ${rpc ? "your RPC first, public RPCs as fallback" : "public RPCs"}.\n`);
  if (bot.round) process.stdout.write(`Continue from ${v.journal ?? "swarm.jsonl"}: last round ${bot.round}.\n`);
  process.stdout.write(`Open http://${host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host}:${at.port}\n`);
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") process.stdout.write("Caution: other machines can open swarmium-agent and control it. swarmium-agent has no login.\n");
  if (v.start && everyMs) bot.start();
}

main().catch((e: unknown) => {
  process.stderr.write(`swarmium-agent: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
