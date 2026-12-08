import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { builtinAgents, type AgentFn } from "swarmium-runner";
import type { Spec } from "swarmium-spec";

import { aiAgent, defaultModel, providerLabel, type Create, type Provider } from "./agent.js";

export type BuildOptions = {
  spec: Spec;
  /** Folder of the spec file. skills/<agent name>.md next to it adds instructions to that AI agent. */
  dir: string;
  builtin?: boolean;
  model?: string;
  provider?: Provider;
  /** A JS module that exports agent name → AgentFn. Those agents replace the built-in ones. */
  plugin?: string;
  onText?: (agent: string, text: string) => void;
  create?: Create;
};

/** "30s", "5m", "1h" → milliseconds. "0" = no schedule. */
export function parseEvery(s: string): number {
  if (s === "0") return 0;
  const m = /^(\d+)(s|m|h)$/.exec(s);
  const ms = m ? Number(m[1]) * { s: 1_000, m: 60_000, h: 3_600_000 }[m[2] as "s" | "m" | "h"] : NaN;
  if (!(ms >= 10_000)) throw new Error("Set --every to 10s or more, for example 30s, 5m or 1h. Use 0 for no schedule.");
  return ms;
}

/** Agent name → code, and agent name → a label for the web UI. */
export async function buildAgents(o: BuildOptions) {
  const builtin = builtinAgents(o.spec);
  const provider = o.provider ?? "anthropic";
  const model = o.builtin ? undefined : (o.model ?? defaultModel(provider));
  const label = o.builtin ? "" : providerLabel(provider, model);
  const agents: Record<string, AgentFn> = {};
  const modes: Record<string, string> = {};
  for (const a of o.spec.agents) {
    const file = join(o.dir, "skills", `${a.name}.md`);
    const skill = existsSync(file) ? readFileSync(file, "utf8") : undefined;
    agents[a.name] = o.builtin ? builtin[a.name] : aiAgent({ spec: o.spec, name: a.name, role: a.role, model, provider, skill, create: o.create, onText: (t) => o.onText?.(a.name, t) });
    modes[a.name] = o.builtin ? "Built-in" : `AI · ${label}${skill ? " · skill" : ""}`;
  }
  if (o.plugin) {
    const mod = (await import(pathToFileURL(resolve(o.plugin)).href)) as { default?: unknown };
    const extra = (mod.default ?? mod) as Record<string, unknown>;
    for (const name of Object.keys(extra)) {
      if (!(name in agents)) throw new Error(`The plugin has agent ${name}, but the spec has no agent with that name.`);
      if (typeof extra[name] !== "function") throw new Error(`The plugin must export a function for agent ${name}.`);
      agents[name] = extra[name] as AgentFn;
      modes[name] = "Plugin";
    }
  }
  return { agents, modes };
}

export const specDir = (file: string) => dirname(resolve(file));
