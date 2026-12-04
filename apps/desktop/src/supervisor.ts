/**
 * Runs the services as child processes: starts them, waits for each one's health, restarts one
 * that exits (backing off), restarts those a settings change touches, stops them all for a
 * restore and starts them again, and stops them for good when the host stops. Each one's output
 * goes to its log (logs/<name>.log).
 *
 * What was started is noted in pids.json, so a start after a crash stops what the last run left
 * (each would otherwise hold its port, or its database).
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import type { Ports, Service } from "./services.js";

export type State = "starting" | "up" | "down" | "stopped";

/** What a child may have from the host's environment: not ELECTRON_*, NODE_* or PYTHON*. */
const PASSED = ["PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "LANG", "LC_ALL", "TZ"];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function healthy(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(4000) });
    return response.ok;
  } catch {
    return false;
  }
}

interface Running {
  service: Service;
  child?: ChildProcess;
  /** The program it was started with, for pids.json. */
  command?: string;
  state: State;
  /** Whether it should be running: an exit while wanted is a crash, restarted. */
  wanted: boolean;
  restarts: number;
}

export class Supervisor extends EventEmitter {
  private readonly running = new Map<string, Running>();
  /** The optional services turned on (remote access). */
  private readonly enabled = new Set<string>();
  private stopping = false;
  private watch?: NodeJS.Timeout;

  constructor(
    services: Service[],
    private readonly ports: Ports,
    private env: Record<string, string>,
    private readonly logPath: (name: string) => string,
    private readonly pidsFile: string
  ) {
    super();
    for (const service of services)
      this.running.set(service.name, { service, state: "stopped", wanted: false, restarts: 0 });
  }

  states(): Record<string, State> {
    return Object.fromEntries([...this.running].map(([name, run]) => [name, run.state]));
  }

  /** The environment every service starts with from now on (a settings change). */
  setEnv(env: Record<string, string>): void {
    this.env = env;
  }

  /** Whether a service runs: every one but the optional ones not turned on. */
  private runs(run: Running): boolean {
    return !run.service.optional || this.enabled.has(run.service.name);
  }

  /** Start every service; resolves once all are healthy, rejects naming those that aren't. */
  async start(timeoutMs = 120_000): Promise<void> {
    this.stopLeftovers();
    const runs = [...this.running.values()].filter((run) => this.runs(run));
    for (const run of runs) this.launch(run);
    await this.healthy(
      runs.map((run) => run.service.name),
      timeoutMs
    );
    this.watch ??= setInterval(() => void this.check(), 15_000);
  }

  /**
   * Turn an optional service on (started, waited for) or off (stopped). Before `start`, it only
   * notes whether it's to run.
   */
  async enable(name: string, on: boolean, started: boolean, timeoutMs = 60_000): Promise<void> {
    const run = this.running.get(name);
    if (!run?.service.optional) throw new Error(`${name} isn't optional`);
    if (on) this.enabled.add(name);
    else this.enabled.delete(name);
    if (!started) return;
    if (!on) return this.halt(run);
    if (run.wanted) return;
    this.launch(run);
    await this.healthy([name], timeoutMs);
  }

  /** Stop the named services and start them again (with the environment as it is now). */
  async restart(names: string[], timeoutMs = 120_000): Promise<void> {
    const runs = names
      .flatMap((name) => this.running.get(name) ?? [])
      .filter((run) => this.runs(run));
    await Promise.all(runs.map((run) => this.halt(run)));
    for (const run of runs) this.launch(run);
    await this.healthy(names, timeoutMs);
  }

  /** Stop every service, do `work`, then start them again (a restore). The gateway, in the host,
   * stays: the window sees services starting, not a gateway gone. */
  async whileStopped<T>(work: () => Promise<T>): Promise<T> {
    const runs = [...this.running.values()].filter((run) => this.runs(run));
    await Promise.all(runs.map((run) => this.halt(run)));
    try {
      return await work();
    } finally {
      for (const run of runs) this.launch(run);
      await this.healthy(
        runs.map((run) => run.service.name),
        120_000
      ).catch((error) => console.error(error));
    }
  }

  /** Stop every service for good. */
  async stop(): Promise<void> {
    this.stopping = true;
    clearInterval(this.watch);
    await Promise.all([...this.running.values()].map((run) => this.halt(run)));
    writeFileSync(this.pidsFile, "[]");
  }

  private async healthy(names: string[], timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    const waiting = new Set(names);
    while (waiting.size > 0 && Date.now() < deadline && !this.stopping) {
      for (const name of [...waiting]) {
        const run = this.running.get(name)!;
        if (await healthy(run.service.health(this.ports))) {
          waiting.delete(name);
          this.set(run, "up");
        }
      }
      if (waiting.size > 0) await sleep(500);
    }
    if (waiting.size > 0) throw new Error(`not healthy: ${[...waiting].join(", ")}`);
  }

  /** Stop one service: SIGTERM, then SIGKILL after 8 seconds. */
  private async halt(run: Running): Promise<void> {
    run.wanted = false;
    const child = run.child;
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGTERM");
      const killed = sleep(8000).then(() => child.kill("SIGKILL"));
      await Promise.race([exited, killed]);
      await exited;
    }
    run.child = undefined;
    this.set(run, "stopped");
    this.notePids();
  }

  private launch(run: Running): void {
    const { command, args, cwd, env } = run.service.command(this.ports);
    const log = this.logPath(run.service.name);
    mkdirSync(dirname(log), { recursive: true });
    const out = openSync(log, "a");
    const passed = Object.fromEntries(
      PASSED.flatMap((name) => (process.env[name] ? [[name, process.env[name]!]] : []))
    );
    const child = spawn(command, args, {
      cwd,
      env: { ...passed, ...this.env, ...env },
      stdio: ["ignore", out, out],
    });
    closeSync(out); // the child has its own
    run.child = child;
    run.command = command;
    run.wanted = true;
    this.set(run, "starting");
    this.notePids();
    // It couldn't be started at all (its program missing): said, and the host carries on.
    child.on("error", (error) => {
      console.error(`${run.service.name} couldn't start: ${error.message}`);
      this.set(run, "down");
    });
    child.on("exit", (code, signal) => {
      if (this.stopping || !run.wanted || run.child !== child) return;
      this.set(run, "down");
      // Back off: 1 s, 2 s, 4 s … up to a minute between tries.
      const wait = Math.min(60_000, 1000 * 2 ** run.restarts++);
      console.error(`${run.service.name} exited (${signal ?? code}); again in ${wait / 1000} s`);
      setTimeout(() => {
        if (this.stopping || !run.wanted || run.child !== child) return;
        this.launch(run);
      }, wait);
    });
  }

  /** Each service's health, now and then: the tray shows it; a healthy one's back-off resets. */
  private async check(): Promise<void> {
    for (const run of this.running.values()) {
      if (!run.wanted) continue;
      const ok = await healthy(run.service.health(this.ports));
      if (ok) run.restarts = 0;
      if (run.wanted) this.set(run, ok ? "up" : run.state === "starting" ? "starting" : "down");
    }
  }

  private set(run: Running, state: State): void {
    if (run.state === state) return;
    run.state = state;
    this.emit("change", this.states());
  }

  private notePids(): void {
    const pids = [...this.running.values()].flatMap((run) =>
      run.child?.pid ? [{ pid: run.child.pid, command: run.command }] : []
    );
    writeFileSync(this.pidsFile, JSON.stringify(pids));
  }

  /** Stop what a run that didn't stop cleanly left behind: only processes still running ours. */
  private stopLeftovers(): void {
    if (!existsSync(this.pidsFile)) return;
    let pids: { pid: number; command: string }[] = [];
    try {
      pids = JSON.parse(readFileSync(this.pidsFile, "utf8"));
    } catch {
      return;
    }
    for (const { pid, command } of pids) {
      if (pid === process.pid) continue;
      let running = "";
      try {
        running = execFileSync("ps", ["-p", String(pid), "-o", "command="]).toString();
      } catch {
        continue; // gone
      }
      if (running.includes(command)) {
        console.error(`stopping pid ${pid}, left from the last run`);
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }
    }
  }
}
