// Fixed-step simulation (Wallhammer Zero `eng_sim`, determinism tier A). The tick counter is an integer and the step
// is fixed (20 Hz by default), so the state after tick N depends only on the seed, the initial setup and the
// commands stamped for ticks below N: never on the frame rate, the wall clock, rendering or the camera.
//
// - Input is only commands, each stamped with the tick it applies to. They are kept as a log, so seeking back
//   restores a checkpoint and replays the log. A command a system or a handler queues inside a tick is part of the
//   state that tick produces: replaying the tick queues it again, so going back to or before that tick drops it, and
//   a snapshot of a later tick holds it while it is pending.
// - Systems are plain functions run in registration order every tick. Commands of a tick are applied first.
// - State lives in registered `SimState` parts (entity tables, path sets, the event queue). A snapshot is their bytes
//   in registration order, the state hash is a hash of the snapshot.
// - Pause, speed and single-step only decide how many ticks a frame runs; they are not state.
// - Randomness only from named streams of the seed (`random`), keyed by the tick and integers. No `Math.random`.

import type { Disposer } from '../base/dispose.ts';
import { hashInts, streamSeed } from '../gen-core/hash.ts';
import { ByteReader, ByteWriter, hashBytes } from './bytes.ts';
import { EventQueue } from './events.ts';
import { readData, writeData } from './events.ts';
import type { SimData } from './events.ts';

/** A part of the simulation state: saved into snapshots in a fixed order and hashed. */
export interface SimState {
  readonly name: string;
  save(w: ByteWriter): void;
  load(r: ByteReader): void;
}

/** A system: a plain function run once per tick. */
export type System = (sim: Simulation) => void;

export interface Command {
  /** Tick the command applies to (applied before the systems of that tick). */
  readonly tick: number;
  readonly kind: string;
  /** A frozen copy of the data it was queued with. */
  readonly data: SimData;
  /**
   * The tick whose systems or command handlers queued it; undefined for input queued between ticks. Replaying that
   * tick queues it again, so `restore` and `seek` to a tick at or before it drop it from the log.
   */
  readonly issuedIn?: number;
}

export type CommandHandler = (cmd: Command, sim: Simulation) => void;

export interface SimulationOptions {
  /** World seed; named streams derive from it. */
  seed?: string | number;
  /** Ticks per simulated second (integer). Default 20. */
  hz?: number;
  /** Most ticks one frame may run; beyond that simulated time slows down instead of stalling the frame. Default 8. */
  maxTicksPerFrame?: number;
  /** A checkpoint for seeking is kept every this many ticks. Default 200. */
  checkpointEvery?: number;
  /** How many checkpoints are kept besides the one of tick 0. Default 32. */
  checkpoints?: number;
}

const MAGIC = 0x31534857; // "WHS1"

export class Simulation {
  readonly seed: string;
  readonly hz: number;
  readonly events = new EventQueue();
  /** Most ticks one `advance` runs. */
  maxTicksPerFrame: number;
  private readonly systems: { name: string; run: System }[] = [];
  private readonly states: SimState[] = [this.events];
  private readonly handlers = new Map<string, CommandHandler>();
  private readonly commands: Command[] = [];
  private cursor = 0;
  private tickNow = 0;
  private acc = 0;
  private inTick = false;
  private running = true;
  private rate = 1;
  private readonly checkpointEvery: number;
  private readonly checkpointLimit: number;
  private readonly checkpoints = new Map<number, Uint8Array>();
  private readonly tickListeners = new Set<(sim: Simulation) => void>();
  private readonly changeListeners = new Set<() => void>();

  constructor(options: SimulationOptions = {}) {
    this.seed = String(options.seed ?? 0);
    this.hz = Math.round(options.hz ?? 20);
    if (this.hz < 1) throw new Error('Simulation: hz must be at least 1');
    this.maxTicksPerFrame = options.maxTicksPerFrame ?? 8;
    this.checkpointEvery = Math.max(1, options.checkpointEvery ?? 200);
    this.checkpointLimit = options.checkpoints ?? 32;
  }

  /** Ticks run so far; also the tick that runs next. */
  get tick(): number {
    return this.tickNow;
  }

  /** Simulated seconds (for display; logic counts ticks). */
  get time(): number {
    return this.tickNow / this.hz;
  }

  /** Fraction 0–1 of the way from the last tick to the next one, for interpolating the image. */
  get alpha(): number {
    return this.acc;
  }

  get paused(): boolean {
    return !this.running;
  }

  /** Multiplier of simulated time per real second. */
  get speed(): number {
    return this.rate;
  }

  /** Does the simulation move on its own (for the frame loop)? Without systems or queued commands nothing can change. */
  get animating(): boolean {
    return this.running && this.rate > 0 && (this.systems.length > 0 || this.cursor < this.commands.length);
  }

  /** How many systems are registered: none means a tick changes nothing but the queued commands. */
  get systemCount(): number {
    return this.systems.length;
  }

  /** Converts seconds to whole ticks. */
  ticks(seconds: number): number {
    return Math.round(seconds * this.hz);
  }

  // --- Setup -------------------------------------------------------------------------------------------------------

  /**
   * Adds a system after the ones already registered. Names must be unique. Systems define the simulation: one added
   * after ticks ran makes a seek back replay those ticks with it. Not during a tick.
   */
  addSystem(name: string, run: System): void {
    if (this.inTick) throw new Error(`Simulation: system "${name}" added during a tick`);
    if (this.systems.some((s) => s.name === name)) throw new Error(`Simulation: system "${name}" is already registered`);
    const animating = this.animating;
    this.systems.push({ name, run });
    this.systemsChanged(animating);
  }

  /**
   * Removes a system; returns whether it was registered (with `run`: registered with that function). As with
   * `addSystem` after ticks ran, a seek back then replays the past ticks without it. Not during a tick.
   */
  removeSystem(name: string, run?: System): boolean {
    if (this.inTick) throw new Error(`Simulation: system "${name}" removed during a tick`);
    const i = this.systems.findIndex((s) => s.name === name && (run === undefined || s.run === run));
    if (i < 0) return false;
    const animating = this.animating;
    this.systems.splice(i, 1);
    this.systemsChanged(animating);
    return true;
  }

  /**
   * After a system was added or removed. Every checkpoint but the one of tick 0 was made by ticks of the systems as
   * they were, so a seek back must not start from one: they go, and the replay from tick 0 makes them anew. The first
   * system makes a simulation move by itself (`animating`), the last one removed stops it: the listeners of
   * `onChange` are told, so a frame loop at rest wakes up.
   */
  private systemsChanged(wasAnimating: boolean): void {
    for (const t of [...this.checkpoints.keys()]) if (t > 0) this.checkpoints.delete(t);
    if (this.animating !== wasAnimating) this.changed();
  }

  /** Adds a state part; snapshots save the parts in registration order. Names must be unique. */
  addState(state: SimState): void {
    if (this.states.some((s) => s.name === state.name)) throw new Error(`Simulation: state "${state.name}" is already registered`);
    this.states.push(state);
  }

  /** Handles commands of one kind. A command without a handler is an error when its tick runs. */
  onCommand(kind: string, handler: CommandHandler): void {
    if (this.handlers.has(kind)) throw new Error(`Simulation: command "${kind}" already has a handler`);
    this.handlers.set(kind, handler);
  }

  /** Called after every tick (also during seeking), e.g. to record hashes. Returns an unsubscribe function. */
  onTick(listener: (sim: Simulation) => void): Disposer {
    this.tickListeners.add(listener);
    return () => void this.tickListeners.delete(listener);
  }

  /**
   * Called when pause, speed or the tick change from outside the frame (step, seek, restore), when a command is queued
   * from outside the ticks, and when a system added or removed changes `animating`.
   */
  onChange(listener: () => void): Disposer {
    this.changeListeners.add(listener);
    return () => void this.changeListeners.delete(listener);
  }

  private changed(): void {
    for (const l of this.changeListeners) l();
  }

  // --- Input -------------------------------------------------------------------------------------------------------

  /**
   * Queues a command for `tick` (default: the next tick). A command for a tick that already ran is an error. Queued
   * from inside a tick (by a system or a handler), the default is the tick after it. The commands of one tick apply
   * in this order: those queued from outside the ticks, in the order they were queued, then those queued inside ticks,
   * in the order they were queued; so a replay applies them in the same order however the outside input interleaved
   * with the ticks. `data` is copied, so changing the object afterwards changes neither this run nor a replay.
   */
  command(kind: string, data: SimData = {}, tick = this.tickNow): Command {
    if (this.inTick && tick === this.tickNow) tick++;
    if (!Number.isInteger(tick) || tick < this.tickNow) throw new Error(`Simulation: command "${kind}" for tick ${tick}, but tick ${this.tickNow} is next`);
    const copy: SimData = Object.freeze({ ...data });
    const inside = this.inTick;
    const cmd: Command = inside ? { tick, kind, data: copy, issuedIn: this.tickNow } : { tick, kind, data: copy };
    const log = this.commands;
    let i = log.length;
    // After every command of a later tick moves back; an outside command also goes before the inside ones of its tick.
    while (i > this.cursor && (log[i - 1]!.tick > tick || (!inside && log[i - 1]!.tick === tick && log[i - 1]!.issuedIn !== undefined))) i--;
    log.splice(i, 0, cmd);
    if (inside) return cmd;
    // Checkpoints after this tick belong to a log without this command. (A command queued inside a tick needs no such
    // care: a checkpoint after that tick was made by a run that queued the same command.)
    for (const t of [...this.checkpoints.keys()]) if (t > tick) this.checkpoints.delete(t);
    // A queued command can wake a simulation without systems.
    this.changed();
    return cmd;
  }

  /**
   * The command log (applied and pending). Commands queued inside ticks carry `issuedIn`; the input of a run is the
   * commands without it.
   */
  get commandLog(): readonly Command[] {
    return this.commands;
  }

  /** A uint32 from the named stream of the seed, keyed by the current tick and the given integers. */
  random(stream: string, ...keys: number[]): number {
    return hashInts(streamSeed(this.seed, stream), this.tickNow, ...keys);
  }

  // --- Stepping ----------------------------------------------------------------------------------------------------

  private runTick(): void {
    const t = this.tickNow;
    if (t % this.checkpointEvery === 0 && !this.checkpoints.has(t)) this.keepCheckpoint(t);
    this.events.beginTick(t);
    this.inTick = true;
    // An error thrown by a handler or a system leaves the tick: what is refused during a tick works again afterwards.
    try {
      while (this.cursor < this.commands.length && this.commands[this.cursor]!.tick === t) {
        const cmd = this.commands[this.cursor++]!;
        const h = this.handlers.get(cmd.kind);
        if (!h) throw new Error(`Simulation: no handler for command "${cmd.kind}" (tick ${t})`);
        h(cmd, this);
      }
      for (const s of this.systems) s.run(this);
    } finally {
      this.inTick = false;
    }
    this.tickNow = t + 1;
    for (const l of this.tickListeners) l(this);
  }

  private keepCheckpoint(t: number): void {
    this.checkpoints.set(t, this.snapshot());
    // Keep tick 0 and the newest ones.
    const ticks = [...this.checkpoints.keys()].filter((k) => k !== 0).sort((a, b) => a - b);
    while (ticks.length > this.checkpointLimit) this.checkpoints.delete(ticks.shift()!);
  }

  /** Runs n ticks now, paused or not. */
  step(n = 1): void {
    for (let i = 0; i < n; i++) this.runTick();
    this.acc = 0;
    if (n > 0) this.changed();
  }

  /**
   * Feeds real time (seconds) from the frame: runs as many whole ticks as fit, at most `maxTicksPerFrame`, and keeps
   * the remainder as `alpha`. Returns the number of ticks run.
   */
  advance(realSeconds: number): number {
    if (!this.running || realSeconds <= 0 || this.rate <= 0) return 0;
    this.acc += realSeconds * this.rate * this.hz;
    let n = Math.floor(this.acc);
    this.acc -= n;
    if (n > this.maxTicksPerFrame) n = this.maxTicksPerFrame;
    for (let i = 0; i < n; i++) this.runTick();
    return n;
  }

  pause(): void {
    if (!this.running) return;
    this.running = false;
    this.changed();
  }

  play(): void {
    if (this.running) return;
    this.running = true;
    this.changed();
  }

  setSpeed(speed: number): void {
    if (speed === this.rate) return;
    this.rate = Math.max(0, speed);
    this.changed();
  }

  /**
   * Starts the clock over: restores `snapshot` when given (for example one taken before the first tick), makes the
   * state tick 0 and forgets the checkpoints and the command log, which belong to the old clock. For an app that puts
   * tick 0 at a point of its own time and moves it on a long jump (see `Agendas.setOrigin`).
   */
  rebase(snapshot?: Uint8Array): void {
    if (snapshot) this.restore(snapshot);
    this.tickNow = 0;
    this.acc = 0;
    this.checkpoints.clear();
    this.commands.length = 0;
    this.cursor = 0;
    this.changed();
  }

  /** Pauses and runs exactly one tick. */
  stepOnce(): void {
    this.running = false;
    this.step(1);
  }

  /** Goes to an exact tick: forward by stepping, back by restoring the nearest checkpoint and replaying the log. */
  seek(tick: number): void {
    tick = Math.max(0, Math.floor(tick));
    if (tick < this.tickNow) {
      let best = -1;
      for (const t of this.checkpoints.keys()) if (t <= tick && t > best) best = t;
      if (best < 0) throw new Error(`Simulation: no checkpoint at or before tick ${tick}`);
      this.restore(this.checkpoints.get(best)!);
    }
    for (let t = this.tickNow; t < tick; t++) this.runTick();
    this.acc = 0;
    this.changed();
  }

  // --- State -------------------------------------------------------------------------------------------------------

  /**
   * All state as bytes: the tick, every state part in registration order and, when there are any, the pending commands
   * that were queued inside earlier ticks (the state those ticks produced; without one the bytes end after the parts).
   * Commands queued from outside the ticks are input, not state: they stay in the log.
   */
  snapshot(): Uint8Array {
    const w = new ByteWriter();
    w.u32(MAGIC);
    w.i32(this.tickNow);
    w.u32(this.states.length);
    for (const s of this.states) {
      const part = new ByteWriter();
      s.save(part);
      w.str(s.name);
      w.u32(part.length);
      w.bytes(part.finish());
    }
    const pending = this.commands.filter((c, i) => i >= this.cursor && c.issuedIn !== undefined);
    if (pending.length > 0) {
      w.u32(pending.length);
      for (const c of pending) {
        w.i32(c.tick);
        w.i32(c.issuedIn!);
        w.str(c.kind);
        writeData(w, c.data);
      }
    }
    return w.finish();
  }

  /**
   * Restores a snapshot of this simulation (same state parts). Commands queued from outside for its tick and later
   * ones are replayed from the log. Of those queued inside ticks, the pending ones become the snapshot's own (queued
   * before its tick, also when a seek back has dropped them from the log since); those queued inside the snapshot's
   * tick or a later one are dropped, as running those ticks queues them again.
   */
  restore(bytes: Uint8Array): void {
    const r = new ByteReader(bytes);
    if (r.u32() !== MAGIC) throw new Error('Simulation: not a snapshot');
    const tick = r.i32();
    const n = r.u32();
    if (n !== this.states.length) throw new Error(`Simulation: snapshot has ${n} state parts, the simulation ${this.states.length}`);
    for (const s of this.states) {
      const name = r.str();
      if (name !== s.name) throw new Error(`Simulation: snapshot part "${name}" where "${s.name}" was expected`);
      const len = r.u32();
      const part = new Uint8Array(len);
      r.into(part);
      s.load(new ByteReader(part));
    }
    const pending: Command[] = [];
    if (!r.done) {
      const count = r.u32();
      for (let i = 0; i < count; i++) {
        const at = r.i32();
        const issuedIn = r.i32();
        const kind = r.str();
        pending.push({ tick: at, kind, data: Object.freeze(readData(r)), issuedIn });
      }
    }
    this.tickNow = tick;
    this.acc = 0;
    const log = this.commands;
    let c = 0;
    while (c < log.length && log[c]!.tick < tick) c++;
    this.cursor = c;
    // The commands from outside for `tick` and later stay; every pending one queued inside a tick goes: one queued at
    // or after `tick` is queued again by the replay, an earlier one is the snapshot's.
    const outside = log.splice(c).filter((cmd) => cmd.issuedIn === undefined);
    // Merged as `command` orders them: by tick, the outside ones of a tick first; the snapshot's keep their order.
    let o = 0;
    for (const cmd of pending) {
      while (o < outside.length && outside[o]!.tick <= cmd.tick) log.push(outside[o++]!);
      log.push(cmd);
    }
    while (o < outside.length) log.push(outside[o++]!);
    this.changed();
  }

  /** Hash of the whole state (16 hex digits). Equal hashes mean equal snapshots. */
  stateHash(): string {
    return hashBytes(this.snapshot());
  }
}
