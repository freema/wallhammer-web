// The types of a page's script interface (`exposeScriptApi`): what a picture or benchmark tool, a test or an agent
// finds on the page's global object (`__wh` by default) and what the page hands in.

import type { Vec3 } from '../../base/math.ts';
import type { WeatherState, WeatherTable } from '../../env/index.ts';
import type { GpuMemory, ProgramFault } from '../../gpu/index.ts';
import type { MarkingApi } from '../../platform/index.ts';
import type { FrameStats } from '../../render/index.ts';
import type { SettleWorld } from '../../runtime/index.ts';
import type { FrameProfile } from '../profile.ts';

/** The camera the engine draws through: one of the engine's rigs, or `'other'` (a view of the page's own). */
export type ScriptKind = 'orbit' | 'free' | 'follow' | 'other';

/**
 * A view as `setView` takes it and `getView` gives it. The rig's own fields: an orbit (`PerspectiveOrbitRig`) has
 * `target`, `yawDeg`, `pitchDeg`, `distance`; a free rig (`FreeRig`) `position`, `yawDeg`, `pitchDeg`, `rollDeg`; a
 * following view (`FollowRig`, `ChartFollowView` in its chart's coordinates) `target`, `pivot`, `yawDeg`, `pitchDeg`,
 * `distance` (the wanted boom), `boom` (the drawn one). Any other field belongs to the page (`applyView`, `viewFields`):
 * a place of its own, an hour, a figure to put down.
 */
export interface ScriptView {
  target?: Vec3;
  position?: Vec3;
  pivot?: Vec3;
  yawDeg?: number;
  pitchDeg?: number;
  rollDeg?: number;
  distance?: number;
  boom?: number;
  [field: string]: unknown;
}

/** A named view of the page, for `presets()` and `setView(name)`. */
export interface ViewPreset extends ScriptView {
  name: string;
}

/** A command of the page: a function a script calls by name on the interface, with what `help()` says of it. */
export interface ScriptCommand {
  // `any`: a command's own arguments are the page's; the interface hands on what the script passes.
  run(...args: any[]): unknown;
  /** One line: what it does and what it returns. */
  description: string;
  /** Its arguments as a script writes them, e.g. `'x, z, seconds?'`. Default none. */
  args?: string;
}

/** One member of the interface as `help()` lists it. */
export interface ScriptMember {
  name: string;
  /** Arguments of a method (`'frames = 30'`); empty for a value or a method without arguments. */
  args: string;
  description: string;
  /** `'engine'`: a built-in member; `'page'`: a command or value the page added. */
  from: 'engine' | 'page';
}

/** What `stats()` returns: the last frame's numbers and the engine's, then the page's own (`ScriptApiOptions.stats`). */
export interface ScriptStats extends FrameStats {
  /** The graphics device as the browser names it (a software renderer names itself here). */
  renderer: string;
  /** GPU memory the device counts. */
  memory: GpuMemory;
  /** Programs the driver is still compiling. */
  compiling: number;
  /** With a simulation (`ScriptApiOptions.simulation`): its tick and the hash of its state. */
  tick?: number;
  state?: string;
  [field: string]: unknown;
}

export interface ScriptApiOptions<C extends Record<string, ScriptCommand> = Record<string, ScriptCommand>> {
  /** The property of the page's global object; default `'__wh'`. */
  name?: string;
  /** Whether to put the interface on the global object (`exposeGlobal` of platform); default true. */
  install?: boolean;
  /** A fixed `kind`; default the kind of the rig the engine draws through at the time it is read. */
  kind?: ScriptKind;
  /** The page's work before its first picture (content built in workers, say): `ready` waits for it too. */
  ready?: Promise<unknown>;
  /** Named views (`presets()`, `setView(name)`); a function for a list that depends on the page's state. */
  presets?: readonly ViewPreset[] | (() => readonly ViewPreset[]);
  /**
   * The page's own part of a view, called by `setView` first (a place of its own, an hour, a figure to put down). True
   * means it applied the whole view itself: the rig's fields are then left alone.
   */
  applyView?(view: ScriptView): boolean | void;
  /** Further fields of `getView` (the page's own coordinates of the eye, say). */
  viewFields?(): Record<string, unknown>;
  /**
   * Adds `setWeather`, which goes through `Environment.setWeather`: true for the engine's `WEATHER_PRESETS`, or the
   * page's own named weathers (each over `DEFAULT_WEATHER`), which then are the only names. Without it there is no
   * `setWeather`.
   */
  weathers?: boolean | WeatherTable;
  /**
   * Whether the page's state lives in the engine's simulation: adds `setTick` and the tick and state hash to
   * `stats()`. Default whether the engine's simulation has at least one system when the interface is made
   * (`Simulation.systemCount`), paused or not; a page that adds its systems later says so here.
   */
  simulation?: boolean;
  /**
   * Whether the environment's hour of the day sets the page's light: adds `setTimeOfDay`. Default whether the
   * environment is in the `'day'` mode; false for a page that sets the sun itself whatever the hour says.
   */
  timeOfDay?: boolean;
  /** Streamed worlds whose pictures `settled` waits for (`StreamedWorld.idle`); a function for a list that changes. */
  worlds?: readonly SettleWorld[] | (() => readonly SettleWorld[]);
  /** A condition of the page's own that `settled` and `isSettled` wait for as well. */
  settled?(): boolean;
  /** Further fields of `stats()`; they win over the built-in ones of the same name. */
  stats?(): Record<string, unknown>;
  /** The page's URL hash that rebuilds its state (without `#`); default the address bar's. */
  hash?(): string;
  /**
   * Advances the scene by one frame for the running part of `profile` (clocks, the simulation, layer data); without it
   * the profile measures only the still frame.
   */
  profileStep?(index: number): void;
  /** The marks of the page (`installEngineMarking`), as the member `marks`; null or left out: none. */
  marks?: MarkingApi | null;
  /** The page's commands by name. A command named as a built-in member replaces it. */
  commands?: C;
}

/**
 * A page's script interface. Members marked optional are present only where they apply: `presets` with presets,
 * `setView` and `getView` with a view to set (a rig, or `applyView`), `setTimeOfDay` with an hour of the day
 * (`ScriptApiOptions.timeOfDay`), `setTick` with a simulation, `setWeather` with weathers, `marks` with marks. What is
 * present is decided when the interface is made.
 */
export interface ScriptApi {
  /** The version of this contract; a tool can tell what it may call. */
  readonly contract: number;
  /** The engine's version (`ENGINE_VERSION`). */
  readonly version: string;
  /** The camera the engine draws through now. */
  readonly kind: ScriptKind;
  /** Resolves after the first frame drawn once the page's own `ready` resolved, or at `dispose` when that comes first. */
  readonly ready: Promise<void>;
  /** Renders frames until `isSettled()` (or `timeoutMs`, default 60 000, passes): true when settled. */
  settled(timeoutMs?: number): Promise<boolean>;
  /** No program compiling, every streamed world idle, the page's own condition holds. */
  isSettled(): boolean;
  presets?(): ViewPreset[];
  setView?(view: ScriptView | string): void;
  getView?(): ScriptView;
  /** Pauses the animation clock at `seconds` and draws the frame. */
  setTime(seconds: number): void;
  setTimeOfDay?(hour: number): void;
  setTick?(tick: number): void;
  setWeather?(weather: string | Partial<WeatherState>): void;
  stats(): ScriptStats;
  /** Milliseconds of one frame of the current view, the graphics work finished (`Renderer.benchmark`). */
  measureFrame(frames?: number): number;
  /** The same as `measureFrame`. */
  benchmark(frames?: number): number;
  /** The frame and the cost of every layer (`profileFrame`). */
  profile(frames?: number): FrameProfile;
  /** `profile` as a table (`formatProfile`). */
  profileText(frames?: number): string;
  /** Every shader program checked: the faults, empty when all compile and link. */
  shaders(): ProgramFault[];
  /** The URL hash that rebuilds the page's state. */
  hash(): string;
  /** Every member with its arguments and one line on what it does. */
  help(): ScriptMember[];
  marks?: MarkingApi;
  /** Takes the interface off the global object and resolves `ready`; it stays usable for whoever holds it. */
  dispose(): void;
}

/** The interface with the page's commands as members of their own. */
export type ScriptApiWith<C extends Record<string, ScriptCommand>> = Omit<ScriptApi, keyof C> & { [K in keyof C]: C[K]['run'] };
