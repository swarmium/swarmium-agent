# swarmium-agent

Run an AI agent swarm on your own machine and control it from the browser.

One process runs your swarm on a schedule. Each agent asks a model once per round (Claude, OpenRouter, any OpenAI-compatible API or Codex) and acts only through the tools of its role. The [swarmium-spec](../swarmium-spec) controls engine checks each action before it changes the state. You see each step live, you approve orders and you can stop the swarm with one click.

The web page puts the agents first, not a dashboard. Each agent has a thread. Its avatar shows what it does now. It comes back to you only when an order needs your approval.

Orders run in dry run. swarmium-agent records each order and never sends it. It never asks for a private key and never signs a transaction.

## Start

```sh
pnpm install && pnpm build
node dist/cli.js examples/spec.json --every 5m
```

Then open http://127.0.0.1:3310 and click **Start**.

Make a spec with the spec builder at [dapp.swarmium.io](https://dapp.swarmium.io), or copy `examples/spec.json`.

To try swarmium-agent without a model, use the built-in agents:

```sh
node dist/cli.js examples/spec.json --builtin --every 30s
```

## The web page

| Part | What it shows |
|---|---|
| Roster | The swarm and each agent, with the last step and its time. The avatar shows the status: it rests, it takes its turn (a gold ring turns), it waits for your approval (a gold ring pulses), its last action was blocked (an orange ring), or it is done for this round. Hover an avatar to read the current action. |
| Swarm thread | All steps of all agents, round by round. Each round line names its Elysium block. Click it to see the prices of that round. |
| Agent thread | The steps of one agent and what it says about them. |
| Approval card | An order that needs your approval shows as a card in the thread, with Approve and Do not approve. |
| Swarm state | The panel at the right: the next round, the Elysium block, the prices, the positions against the max position, the loss today against the limit, the controls, the notes and the kill switch. Click the screen icon to show or hide it. |
| Wallpaper | It follows the time of day on your machine: dawn, day, dusk and night. At night the page is dark. |

## Model access

swarmium-agent works with the model you choose. Set it with `--provider`:

| Provider | What it uses | Set up | Default model |
|---|---|---|---|
| `anthropic` | The Claude API | `ant auth login`, or set `ANTHROPIC_API_KEY` | `claude-opus-5-5` |
| `openrouter` | Any model on OpenRouter | Set `OPENROUTER_API_KEY` | `anthropic/claude-opus-5.5` |
| `openai` | Any API in the OpenAI Chat Completions format: OpenAI, Gemini, DeepSeek, Groq, xAI, Mistral, Ollama, LM Studio, vLLM | Set `OPENAI_BASE_URL` (default `https://api.openai.com/v1`) and `OPENAI_API_KEY` (a local server needs no key) | None: set `--model` |
| `codex` | The Codex CLI on your machine, with its own sign-in | Install the Codex CLI, then run `codex login` | The model of your Codex settings |

Without `--provider`, swarmium-agent uses `openrouter` when `OPENROUTER_API_KEY` is set, otherwise `anthropic`. `--model` changes the model on each provider.

```sh
swarmium-agent spec.json                                              # Claude API
OPENROUTER_API_KEY=... swarmium-agent spec.json                       # OpenRouter
OPENAI_API_KEY=... swarmium-agent spec.json --provider openai --model <model id>
OPENAI_BASE_URL=http://localhost:11434/v1 swarmium-agent spec.json --provider openai --model <local model>
swarmium-agent spec.json --provider codex                             # Codex CLI
```

On `anthropic`, `openrouter` and `openai`, each agent gets the tools of its role as model tools. The model must support tool calls. On `codex`, swarmium-agent runs `codex exec` once for each agent turn, in a read-only sandbox in an empty folder, and asks for the actions as JSON in a fixed schema. A Codex turn takes a few seconds longer than an API call.

Keys stay on your machine. swarmium-agent never shows them in the web page, in the journal or in its output. Each round makes one request for each agent, so a swarm of 4 agents every 5 minutes makes about 1,150 requests each day. Set `--every` and the model to fit your budget.

On Claude models that support it, swarmium-agent asks for server-side fallback. When the model does not answer a turn, the API can run the turn again on a different model. When there is still no answer, the agent does nothing in that round and the run log shows an error.

Each action from each provider goes through the same controls engine. A model that sends an action outside its role, outside the markets or above a limit gets a block, and the run log shows the reason.

## Elysium RPC

swarmium-agent reads the latest Elysium block from public RPCs. To read through your own RPC first, set `ELYSIUM_RPC_URL`. The public RPCs stay as fallback, so a round still reads the block when your RPC is down.

```sh
ELYSIUM_RPC_URL=https://your-elysium-rpc swarmium-agent spec.json
```

Use the environment, not a flag, because an RPC URL often holds a key and other users of the machine can read process flags.

## How it works

```
every --every          one round
   │                      │
   ▼                      ▼
 read market  ──►  agents act in spec order  ──►  controls engine  ──►  shared state + journal
 (Hyperliquid mids,     Scout: note               markets, max position,     (dry run)
  Elysium block)        Planner: note             daily loss, one agent
                        Executor: order           per market, approval,
                        Risk: note, stop          kill switch
```

| Part | What it does |
|---|---|
| Round | swarmium-agent reads live mid prices from Hyperliquid and the latest Elysium block, then each agent acts once, in spec order. |
| AI agent | One model request per round. The agent gets the round, the prices, the shared state and the controls. It acts only with the tools of its role. |
| Controls engine | `checkAction` from swarmium-spec. It blocks an action outside the controls and sends an order to approval when the spec asks for approval. |
| Approvals | The order waits as a card in the thread. Approve it or do not approve it. No answer in 10 minutes = not approved. |
| Kill switch | A Risk agent sends the stop. The controls engine checks the stop like any other action. After a stop, the swarm needs a new journal. |
| Journal | Each step goes to a JSONL file (`--journal`, default `swarm.jsonl`). After a restart, swarmium-agent continues from it and never applies an action twice. |
| Schedule | `--every 5m` runs one round each 5 minutes after you click Start. `--start` starts the schedule when swarmium-agent starts. |

## Skills

Put a Markdown file at `skills/<agent name>.md` next to the spec. swarmium-agent adds it to the instructions of that agent. See `examples/skills/scout-1.md`.

## Plugins

Use your own code for some agents and keep a model for the others. A plugin is a JS module that exports agent name to function:

```js
// agents.js
export default {
  "exec-1": ({ state, market }) => {
    const plan = state.notes.plan;
    if (!plan) return [];
    return [{ kind: "order", market: "BTC", side: "buy", sizeUsd: 250 }];
  },
};
```

```sh
swarmium-agent spec.json --plugin ./agents.js
```

An agent function gets `{ round, spec, state, market }` and returns a list of actions: `note`, `order` or `stop`. The controls engine checks plugin actions too. You can also use swarmium-agent from code:

```ts
import { Bot, aiAgent, serve } from "swarmium-agent";
```

## Run it as a service

```ini
# ~/.config/systemd/user/swarmium-agent.service
[Service]
WorkingDirectory=%h/swarm
ExecStart=/usr/bin/env swarmium-agent spec.json --every 5m --start
Restart=on-failure

[Install]
WantedBy=default.target
```

```sh
systemctl --user enable --now swarmium-agent
```

## Options

| Option | Default | |
|---|---|---|
| `--every TIME` | `5m` | Time between rounds: `30s`, `5m`, `1h`. `0` = only when you click Run round. |
| `--start` | off | Start the schedule when swarmium-agent starts. |
| `--journal FILE` | `swarm.jsonl` | JSONL journal. |
| `--provider NAME` | `anthropic` | `anthropic`, `openrouter`, `openai` or `codex`. See [Model access](#model-access). Default `openrouter` when `OPENROUTER_API_KEY` is set. |
| `--model ID` | per provider | Model for the AI agents. See [Model access](#model-access). Necessary on `openai`. |
| `--builtin` | off | Use the built-in agents. No credentials needed. |
| `--plugin FILE` | | JS module with your own agents. |
| `--port N` | `3310` | |
| `--host HOST` | `127.0.0.1` | |

| Environment | |
|---|---|
| `ANTHROPIC_API_KEY` | Claude API key, if you do not use `ant auth login`. |
| `OPENROUTER_API_KEY` | Send the model requests to OpenRouter. |
| `OPENAI_BASE_URL` | URL of an OpenAI-compatible API, for `--provider openai`. Default `https://api.openai.com/v1`. |
| `OPENAI_API_KEY` | Key for that API. A local server needs no key. |
| `ELYSIUM_RPC_URL` | Your own Elysium RPC. It goes first, the public RPCs stay as fallback. |

## Security

The web page has no login. By default swarmium-agent listens on 127.0.0.1 only, so only your machine can open it. The server answers only requests for its local address and refuses POST requests from other origins, so other web pages in your browser cannot control it. If you use `--host 0.0.0.0`, each machine that can reach the port can control swarmium-agent: put it behind a VPN or a proxy with a login.

## License

Apache-2.0
