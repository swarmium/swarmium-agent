# Changelog

## v0.2.1

- `--builtin` uses the built-in agents and needs no credentials. The old flag name still works.
- The web page labels these agents "Built-in".
- Uses swarmium-runner v0.2.0 (`builtinAgents`).

## v0.2.0

- New web page: a roster of agents instead of panels. Each agent has a thread, and its avatar shows its status (rests, takes its turn, waits for approval, blocked, done). Hover an avatar to read the current action.
- Approval cards in the thread, a swarm thread with one line per round (Elysium block and prices), and a swarm state panel with positions, loss today, controls, notes and the kill switch.
- The wallpaper follows the time of day. At night the page is dark. The page uses the Swarmium fonts, served by swarmium-agent itself.
- Any model provider, with `--provider`: `anthropic` (Claude API), `openrouter` (`OPENROUTER_API_KEY`, default model `anthropic/claude-opus-5.5`), `openai` (any OpenAI-compatible API at `OPENAI_BASE_URL`: OpenAI, Gemini, DeepSeek, Groq, xAI, Mistral, Ollama, LM Studio, vLLM) and `codex` (the Codex CLI with its own sign-in, read-only sandbox, actions as JSON in a fixed schema).
- A model cannot change the kind of an action with an extra field.
- `ELYSIUM_RPC_URL`: read Elysium through your own RPC first, with the public RPCs as fallback.
- The state has the agent that takes its turn now and the market data of each round.
- The agent instructions say that `"killSwitch": true` means the kill switch is available, not that the swarm is stopped.

## v0.1.0

- `swarmium-agent <spec.json>`: one process runs a swarm on your machine. Open http://127.0.0.1:3310 to control it.
- AI agents: each agent asks Claude once per round and acts only through the tools of its role (note, order, stop). The swarmium-spec controls engine checks each action. Orders run in dry run.
- Schedule with `--every`, Start and Pause in the browser, `--start` for a service.
- Approvals in the browser for each order when the spec asks for approval. No answer in 10 minutes = not approved.
- Kill switch: a Risk agent sends the stop, and the controls engine checks it.
- JSONL journal: swarmium-agent continues from it after a restart and never applies an action twice.
- Skills: `skills/<agent name>.md` next to the spec adds instructions to that agent.
- Plugins: `--plugin agents.js` replaces agents with your own code. `--demo` uses the example agents and needs no credentials.
- Live update of the web page through server-sent events. The server answers only its local address and refuses POST requests from other origins.
