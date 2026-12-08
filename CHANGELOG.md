# Changelog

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
