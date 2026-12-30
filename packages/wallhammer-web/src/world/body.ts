// What the fixed-step bodies of world (`Walker`, `ChartWalker`, `WheeledBody`, `WheeledGroup`, `FlyingBody`,
// `RollingBody`) share:
// the hooks around the steps of one `advance` call, and a body's saved state as a part of a simulation's state (the
// `SimState` shape of sim, matched structurally, since world does not import sim).

/** Where a state part writes its bytes (the `bytes` method of sim's `ByteWriter` fits). */
export interface ByteSink {
  bytes(a: ArrayBufferView): void;
}

/** Where a state part reads its bytes from (the `into` method of sim's `ByteReader` fits). */
export interface ByteSource {
  into(target: ArrayBufferView): void;
}

/** A body as one part of a simulation's state: matches `SimState` of sim (`Simulation.addState`). */
export interface BodySimState {
  readonly name: string;
  save(w: ByteSink): void;
  load(r: ByteSource): void;
}

/**
 * Calls around every fixed step of one `advance` call. Make the object once and pass the same one every frame. A hook
 * may `teleport` the body: the call then runs no further step.
 */
export interface StepHooks<I> {
  /**
   * Before every step, with the intent that step uses: it may change it (a controller writing the step's input from
   * the body's state now). `i` counts the steps of this call from 0.
   */
  beforeStep?(intent: I, i: number): void;
  /** After every step, before the next one: a force for the next step, an obstacle moved, a timeline. */
  afterStep?(i: number): void;
}

/**
 * The `simState` of a body: its saved state (`bytes` long) as a part of a simulation's state, once the simulation's
 * rate is checked against the body's step rate (one step of the body per tick of the simulation).
 */
export function bodySimState(owner: string, name: string, sim: { readonly hz: number }, stepHz: number, bytes: number, save: (out: Uint8Array) => void, load: (bytes: Uint8Array) => void): BodySimState {
  if (sim.hz !== stepHz) {
    throw new Error(`${owner}.simState: the simulation steps at ${sim.hz} Hz and the body at ${stepHz} Hz; a body steps once per tick, so give it stepHz ${sim.hz} (or the simulation hz ${stepHz})`);
  }
  const buf = new Uint8Array(bytes);
  return {
    name,
    save: (w) => {
      save(buf);
      w.bytes(buf);
    },
    load: (r) => {
      r.into(buf);
      load(buf);
    },
  };
}
