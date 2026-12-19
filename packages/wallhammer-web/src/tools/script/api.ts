// The script interface of a page: one call (`exposeScriptApi`) puts a typed, self-describing object on the page's
// global object (`__wh` by default) that a picture or benchmark tool, a test or an agent drives: readiness, views,
// clocks, weather, numbers, the frame's cost, the shader check and `help()`. Built-in members exist only where they
// apply; the page adds its own commands. Every setter draws the frame at once, so a picture taken right after it is
// current.

import type { Disposer } from '../../base/dispose.ts';
import { ENGINE_VERSION } from '../../base/version.ts';
import { WEATHER_PRESETS } from '../../env/index.ts';
import type { WeatherState, WeatherTable } from '../../env/index.ts';
import { addressHash, exposeGlobal } from '../../platform/index.ts';
import type { Engine, EngineView, SettleOptions } from '../../runtime/index.ts';
import { formatProfile, profileFrame } from '../profile.ts';
import { BUILT_IN_MEMBERS } from './members.ts';
import type { ScriptApiOptions, ScriptApiWith, ScriptCommand, ScriptMember, ScriptStats, ScriptView, ViewPreset } from './types.ts';
import { applyRigFields, hasRig, rigFields, viewKind } from './view.ts';

/** The version of the contract of the interface (`ScriptApi.contract`): raised when a member changes its meaning. */
export const SCRIPT_API_CONTRACT = 1;

/** Members a page's command may not replace: what every tool relies on to find its way. */
const FIXED_MEMBERS = new Set(['contract', 'version', 'kind', 'ready', 'help', 'dispose']);

/**
 * Makes the script interface of a page drawn by `engine` and, unless `options.install` is false, puts it on the
 * page's global object as `options.name` (default `__wh`). Call it last in the page's setup, once the scene is built
 * (hand later work in as `options.ready`): which built-in members are present is decided then. `ready` resolves at the
 * first frame drawn after that; the engine is asked for one. `C`, the page's commands, makes each of them a typed
 * member of the result; none by default.
 */
export function exposeScriptApi<V extends EngineView, C extends Record<string, ScriptCommand> = {}>(engine: Engine<V>, options: ScriptApiOptions<C> = {}): ScriptApiWith<C> {
  const env = engine.env;
  // Which members apply is decided now, so the page makes the interface last in its setup.
  const simulation = options.simulation ?? engine.sim.systemCount > 0;
  const timeOfDay = options.timeOfDay ?? env.mode === 'day';
  // The engine's presets with `true`, the page's own table otherwise.
  const weathers: WeatherTable | undefined = options.weathers === true ? WEATHER_PRESETS : options.weathers || undefined;
  const draw = (): void => engine.renderNow();

  // Readiness: the page's own promise, then the next frame drawn. `dispose` resolves it too, so nobody waits for a
  // frame that the interface no longer watches for.
  let pageReady = options.ready === undefined;
  let disposed = false;
  let removeHook: Disposer = () => {};
  let resolveReady: () => void = () => {};
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    Promise.resolve(options.ready).then(() => {
      pageReady = true;
      if (disposed) return;
      removeHook = engine.renderer.onBeforeFrame(() => {
        removeHook();
        resolve();
      });
      engine.invalidate();
    }, reject);
  });

  const settle: SettleOptions = {
    ...(options.worlds ? { worlds: options.worlds } : {}),
    until: () => pageReady && (options.settled?.() ?? true),
  };

  const presetList = (): ViewPreset[] => {
    const p = options.presets;
    return (typeof p === 'function' ? p() : (p ?? [])).map((v) => ({ ...v }));
  };
  const presetNamed = (name: string): ViewPreset => {
    const list = presetList();
    const found = list.find((v) => v.name === name);
    if (!found) throw new Error(`setView: no preset "${name}"; the presets are ${list.map((v) => v.name).join(', ') || 'none'}`);
    return found;
  };

  const api: Record<string, unknown> = {
    contract: SCRIPT_API_CONTRACT,
    version: ENGINE_VERSION,
    get kind() {
      return options.kind ?? viewKind(engine.view);
    },
    ready,
    settled: (timeoutMs?: number): Promise<boolean> => engine.settle({ ...settle, ...(timeoutMs !== undefined ? { timeoutMs } : {}) }),
    isSettled: (): boolean => engine.isSettled(settle),
  };

  if (options.presets) api.presets = presetList;
  if (options.applyView || hasRig(engine.view)) {
    api.setView = (view: ScriptView | string): void => {
      const v = typeof view === 'string' ? presetNamed(view) : view;
      if (!v || typeof v !== 'object') throw new Error('setView: give a view (the fields getView returns) or the name of a preset');
      if (options.applyView?.(v) !== true) applyRigFields(engine.view, v);
      draw();
    };
    api.getView = (): ScriptView => ({ ...rigFields(engine.view), ...(options.viewFields?.() ?? {}) });
  }

  api.setTime = (seconds: number): void => {
    engine.setTime(seconds);
    draw();
  };
  if (timeOfDay) {
    api.setTimeOfDay = (hour: number): void => {
      engine.setTimeOfDay(hour);
      draw();
    };
  }
  if (simulation) {
    api.setTick = (tick: number): void => {
      engine.sim.pause();
      engine.sim.seek(tick);
      draw();
    };
  }
  if (weathers) {
    api.setWeather = (weather: string | Partial<WeatherState>): void => {
      env.setWeather(weather, { from: weathers });
      draw();
    };
  }

  api.stats = (): ScriptStats => ({
    ...engine.renderer.lastStats,
    renderer: engine.device.name,
    memory: engine.device.memory(),
    compiling: engine.device.compiling(),
    ...(simulation ? { tick: engine.sim.tick, state: engine.sim.stateHash() } : {}),
    ...(options.stats?.() ?? {}),
  });
  const measureFrame = (frames = 30): number => {
    // The view takes the canvas size, as before a frame of the loop.
    draw();
    return engine.renderer.benchmark(engine.view, frames);
  };
  api.measureFrame = measureFrame;
  api.benchmark = measureFrame;
  const profile = (frames = 20) => {
    draw();
    const p = profileFrame(engine.renderer, engine.view, { frames, ...(options.profileStep ? { step: options.profileStep } : {}) });
    draw();
    return p;
  };
  api.profile = profile;
  api.profileText = (frames = 20): string => formatProfile(profile(frames));
  api.shaders = () => engine.checkShaders();
  api.hash = (): string => options.hash?.() ?? addressHash();
  if (options.marks) api.marks = options.marks;

  const commands = Object.entries(options.commands ?? {}) as [string, ScriptCommand][];
  for (const [name, command] of commands) {
    if (FIXED_MEMBERS.has(name)) throw new Error(`exposeScriptApi: a command may not replace the member ${name}`);
    api[name] = (...args: unknown[]): unknown => command.run(...args);
  }

  // The weathers' names belong in the line of `setWeather`.
  const describe = (name: string, text: string): string => (name === 'setWeather' && weathers ? `${text} Weathers: ${Object.keys(weathers).join(', ')}.` : text);
  api.help = (): ScriptMember[] => {
    const own = new Set(commands.map(([name]) => name));
    const members: ScriptMember[] = [];
    for (const [name, m] of Object.entries(BUILT_IN_MEMBERS)) {
      if (name in api && !own.has(name)) members.push({ name, args: m.args, description: describe(name, m.description), from: 'engine' });
    }
    for (const [name, c] of commands) members.push({ name, args: c.args ?? '', description: c.description, from: 'page' });
    return members;
  };

  let removeGlobal: (() => void) | null = options.install === false ? null : exposeGlobal(options.name ?? '__wh', api);
  api.dispose = (): void => {
    removeGlobal?.();
    removeGlobal = null;
    disposed = true;
    removeHook();
    resolveReady();
  };
  return api as unknown as ScriptApiWith<C>;
}
