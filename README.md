# swarmium-agent

Run an AI agent swarm on your own machine and control it from the browser.

One process runs your swarm on a schedule. Each agent asks Claude once per round and acts only through the tools of its role. The [swarmium-spec](../swarmium-spec) controls engine checks each action before it changes the state. You see each step live, you approve orders and you can stop the swarm with one click.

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

## Claude sign-in

The AI agents use the Anthropic SDK. Sign in once on the machine that runs swarmium-agent:

```sh
ant auth login        # or set ANTHROPIC_API_KEY
```

The default model is `claude-opus-5-5`. Use `--model` to change it. Each round makes one request for each agent, so a swarm of 4 agents every 5 minutes makes about 1,150 requests each day. Set `--every` to fit your budget.

On models that support it, swarmium-agent asks for server-side fallback. When the model does not answer a turn, the API can run the turn again on a different model. When there is still no answer, the agent does nothing in that round and the run log shows an error.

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
| Approvals | The order waits in the **Approvals** panel. Approve it or do not approve it. No answer in 10 minutes = not approved. |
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
| `--model ID` | `claude-opus-5-5` | Claude model for the AI agents. |
| `--demo` | off | Use the example agents. No credentials needed. |
| `--plugin FILE` | | JS module with your own agents. |
| `--port N` | `3310` | |
| `--host HOST` | `127.0.0.1` | |

## Security

The web page has no login. By default swarmium-agent listens on 127.0.0.1 only, so only your machine can open it. The server answers only requests for its local address and refuses POST requests from other origins, so other web pages in your browser cannot control it. If you use `--host 0.0.0.0`, each machine that can reach the port can control swarmium-agent: put it behind a VPN or a proxy with a login.

## License

Apache-2.0
