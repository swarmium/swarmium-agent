import { randomUUID } from "node:crypto";
import { closeSync, existsSync, fstatSync, openSync, readSync } from "node:fs";

import { replay, runSwarm, type AgentFn, type Entry, type Market } from "swarmium-runner";
import { readChain, readMids, type Action, type Spec, type State } from "swarmium-spec";

export type BotOptions = {
  spec: Spec;
  /** Agent name → its code: AI, built-in or a plugin. */
  agents: Record<string, AgentFn>;
  /** Agent name → a label for the web UI, for example "AI · claude-opus-5-5". */
  modes?: Record<string, string>;
  /** JSONL journal. The bot continues from it after a restart. */
  journal: string;
  /** Time between scheduled rounds. 0 = only when you click Run round. */
  everyMs: number;
  /** Your own Elysium RPC URL. It goes first, the public RPCs stay as fallback. */
  rpc?: string;
  read?: (spec: Spec) => Promise<Market>;
  /** An order without an answer is not approved after this time. Default 10 minutes. */
  approvalTimeoutMs?: number;
};

type Pending = { id: string; action: Extract<Action, { kind: "order" }>; at: number; done: (ok: boolean) => void };
export type Thought = { t: string; round: number; agent: string; text: string };
/** The market data that one round read. */
export type RoundRead = Market & { round: number; t: string };

const liveRead = async (spec: Spec, rpc?: string): Promise<Market> => {
  const [m, c] = await Promise.all([readMids(spec.controls.markets), readChain({ rpc })]);
  if (m.missing.length) throw new Error(`Hyperliquid has no price for ${m.missing.join(", ")}. Remove it from the markets.`);
  return { mids: m.mids, block: c.block };
};

/** One swarm, its schedule and what the web UI shows. Orders run in dry run: the runner never sends them. */
export class Bot {
  readonly spec: Spec;
  log: Entry[];
  thoughts: Thought[] = [];
  rounds: RoundRead[] = [];
  /** The agent that takes its turn now. */
  acting: string | null = null;
  state: State;
  round: number;
  market: Market | null = null;
  busy = false;
  scheduled = false;
  nextAt: number | null = null;
  error = "";
  private kill = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pending = new Map<string, Pending>();
  private listeners = new Set<() => void>();
  private read = 0; // bytes of the journal already in log

  constructor(private o: BotOptions) {
    this.spec = o.spec;
    const lines = this.newLines();
    this.log = lines.map((l) => JSON.parse(l) as Entry).slice(-500);
    ({ state: this.state, lastRound: this.round } = replay(lines));
  }

  /** Complete journal lines written since the last call. */
  private newLines(): string[] {
    if (!existsSync(this.o.journal)) return [];
    const fd = openSync(this.o.journal, "r");
    try {
      const buf = Buffer.alloc(fstatSync(fd).size - this.read);
      readSync(fd, buf, 0, buf.length, this.read);
      const end = buf.lastIndexOf(10) + 1; // a line without its newline is read on the next call
      this.read += end;
      return buf.subarray(0, end).toString("utf8").split("\n").filter((l) => l.trim());
    } finally {
      closeSync(fd);
    }
  }

  // The runner writes each step to the journal before it logs it, so the page can show each step when it happens.
  private step() {
    const lines = this.newLines();
    if (!lines.length) return;
    this.log = [...this.log, ...lines.map((l) => JSON.parse(l) as Entry)].slice(-500);
    this.state = replay(lines, this.state).state;
    this.changed();
  }

  /** Call fn on each change. Returns a function that stops the calls. */
  onChange(fn: () => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private changed() {
    for (const fn of this.listeners) fn();
  }

  /** For AI agents: what an agent says next to its actions. */
  think(agent: string, text: string) {
    this.thoughts = [...this.thoughts.slice(-59), { t: new Date().toISOString(), round: this.round + 1, agent, text }];
    this.changed();
  }

  /** Run one round now. Returns false when a round is already running. */
  async runRound(): Promise<boolean> {
    if (this.busy) return false;
    if (this.state.stopped) {
      this.error = "The swarm is stopped. Start the bot with a new journal to run again.";
      this.changed();
      return false;
    }
    this.busy = true;
    this.error = "";
    this.changed();
    try {
      const r = await runSwarm({
        spec: this.spec,
        agents: this.withKillSwitch(),
        rounds: 1,
        journal: this.o.journal,
        approve: (a) => this.ask(a),
        read: async (s) => {
          const m = (this.market = await (this.o.read ?? ((x: Spec) => liveRead(x, this.o.rpc)))(s));
          this.rounds = [...this.rounds.slice(-49), { round: this.round + 1, t: new Date().toISOString(), ...m }];
          this.changed();
          return m;
        },
        log: () => this.step(),
      });
      this.step();
      this.state = r.state;
      this.round = r.lastRound;
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
    } finally {
      this.kill = false;
      this.busy = false;
      if (this.state.stopped) this.pause();
      this.changed();
    }
    return true;
  }

  /** Run a round now, then one each everyMs. */
  start() {
    if (!this.o.everyMs) throw new Error("This bot has no schedule. Start it with --every, for example --every 5m.");
    if (this.state.stopped) throw new Error("The swarm is stopped. Start the bot with a new journal to run again.");
    this.scheduled = true;
    void this.runRound().then(() => this.next());
  }

  pause() {
    this.scheduled = false;
    this.nextAt = null;
    clearTimeout(this.timer);
    this.changed();
  }

  private next() {
    clearTimeout(this.timer);
    if (!this.scheduled) return;
    this.nextAt = Date.now() + this.o.everyMs;
    this.changed();
    this.timer = setTimeout(() => void this.runRound().then(() => this.next()), this.o.everyMs);
  }

  /** Stop the swarm through its Risk agents, so the controls engine checks the stop like any other action. */
  killSwitch(): Promise<boolean> {
    if (!this.spec.agents.some((a) => a.role === "Risk")) throw new Error("Add a Risk agent to the spec to use the kill switch.");
    this.kill = true;
    this.pause();
    for (const p of [...this.pending.values()]) p.done(false);
    return this.runRound(); // when a round is running, its Risk agent uses the flag in its turn
  }

  // After the kill switch, only Risk agents act, and only to send the stop.
  private withKillSwitch(): Record<string, AgentFn> {
    return Object.fromEntries(this.spec.agents.map((a) => {
      const fn = this.o.agents[a.name];
      return [a.name, (async (v) => {
        this.acting = a.name;
        this.changed();
        try {
          return !this.kill ? await fn(v) : a.role === "Risk" ? [{ kind: "stop" as const, reason: "kill switch" }] : [];
        } finally {
          this.acting = null;
        }
      }) as AgentFn];
    }));
  }

  /** The runner waits here until the owner answers in the web UI. */
  private ask(a: Action): Promise<boolean> {
    if (a.kind !== "order" || this.kill) return Promise.resolve(false);
    const id = randomUUID();
    return new Promise((resolve) => {
      const done = (ok: boolean) => {
        if (!this.pending.delete(id)) return;
        clearTimeout(t);
        resolve(ok);
        this.changed();
      };
      const t = setTimeout(() => done(false), this.o.approvalTimeoutMs ?? 600_000);
      this.pending.set(id, { id, action: a, at: Date.now(), done });
      this.changed();
    });
  }

  /** Answer an approval. Returns false when there is no approval with this id. */
  answer(id: string, ok: boolean) {
    const p = this.pending.get(id);
    p?.done(ok);
    return !!p;
  }

  snapshot() {
    return {
      spec: this.spec,
      modes: this.o.modes ?? {},
      state: this.state,
      round: this.round,
      market: this.market,
      busy: this.busy,
      scheduled: this.scheduled,
      everyMs: this.o.everyMs,
      nextAt: this.nextAt,
      error: this.error,
      pending: [...this.pending.values()].map(({ id, action, at }) => ({ id, action, at })),
      log: this.log.slice(-200),
      thoughts: this.thoughts,
      rounds: this.rounds,
      acting: this.acting,
    };
  }
}
