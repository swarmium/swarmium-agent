# swarmium-agent

Run an AI agent swarm on your own machine and control it from the browser.

One process runs your swarm on a schedule. Each agent asks Claude once per round and acts only through the tools of its role. The [swarmium-spec](../swarmium-spec) controls engine checks each action before it changes the state. You see each step live, you approve orders and you can stop the swarm with one click.

The web page puts the agents first, not a dashboard. Each agent has a thread. Its avatar shows what it does now. It comes back to you only when an order needs your approval.

Orders run in dry run. swarmium-agent records each order and never sends it. It never asks for a private key and never signs a transaction.

## Start

```sh
pnpm install && pnpm build
node dist/cli.js examples/spec.json --every 5m
```

Then open http://127.0.0.1:3310 and click **Start**.

Make a spec with the spec builder at [dapp.swarmium.io](https://dapp.swarmium.io), or copy `examples/spec.json`.

To try swarmium-agent without Claude, use the example agents:

```sh
node dist/cli.js examples/spec.json --demo --every 30s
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

The AI agents use the Anthropic SDK. Sign in once on the machine that runs swarmium-agent:

```sh
ant auth login        # or set ANTHROPIC_API_KEY
```

The default model is `claude-opus-5-5`. Use `--model` to change it.

To use OpenRouter, set `OPENROUTER_API_KEY`. swarmium-agent then sends the same Messages API requests to OpenRouter. The default model is `anthropic/claude-opus-5.5`, and `--model` takes any OpenRouter model id that supports tools, for example `anthropic/claude-haiku-5.5` for a lower cost.

```sh
OPENROUTER_API_KEY=... swarmium-agent spec.json --every 5m
```

The key stays on your machine. swarmium-agent never shows it in the web page, in the journal or in its output. Each round makes one request for each agent, so a swarm of 4 agents every 5 minutes makes about 1,150 requests each day. Set `--every` to fit your budget.

On models that support it, swarmium-agent asks for server-side fallback. When the model does not answer a turn, the API can run the turn again on a different model. When there is still no answer, the agent does nothing in that round and the run log shows an error.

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
| AI agent | One Claude request per round. The agent gets the round, the prices, the shared state and the controls. It acts only with the tools of its role. |
| Controls engine | `checkAction` from swarmium-spec. It blocks an action outside the controls and sends an order to approval when the spec asks for approval. |
| Approvals | The order waits as a card in the thread. Approve it or do not approve it. No answer in 10 minutes = not approved. |
| Kill switch | A Risk agent sends the stop. The controls engine checks the stop like any other action. After a stop, the swarm needs a new journal. |
| Journal | Each step goes to a JSONL file (`--journal`, default `swarm.jsonl`). After a restart, swarmium-agent continues from it and never applies an action twice. |
| Schedule | `--every 5m` runs one round each 5 minutes after you click Start. `--start` starts the schedule when swarmium-agent starts. |

## Skills

Put a Markdown file at `skills/<agent name>.md` next to the spec. swarmium-agent adds it to the instructions of that agent. See `examples/skills/scout-1.md`.

## Plugins

Use your own code for some agents and keep Claude for the others. A plugin is a JS module that exports agent name to function:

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
| `--model ID` | `claude-opus-5-5` | Model for the AI agents. With OpenRouter the default is `anthropic/claude-opus-5.5`. |
| `--demo` | off | Use the example agents. No credentials needed. |
| `--plugin FILE` | | JS module with your own agents. |
| `--port N` | `3310` | |
| `--host HOST` | `127.0.0.1` | |

| Environment | |
|---|---|
| `ANTHROPIC_API_KEY` | Claude API key, if you do not use `ant auth login`. |
| `OPENROUTER_API_KEY` | Send the model requests to OpenRouter. |
| `ELYSIUM_RPC_URL` | Your own Elysium RPC. It goes first, the public RPCs stay as fallback. |

## Security

The web page has no login. By default swarmium-agent listens on 127.0.0.1 only, so only your machine can open it. The server answers only requests for its local address and refuses POST requests from other origins, so other web pages in your browser cannot control it. If you use `--host 0.0.0.0`, each machine that can reach the port can control swarmium-agent: put it behind a VPN or a proxy with a login.

## License

Apache-2.0
