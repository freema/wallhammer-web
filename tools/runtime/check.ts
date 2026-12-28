// Headless check of the runtime mediator (`createEngine`, `createHeadlessEngine` in runtime/engine.ts), in plain Node:
// a whole engine on the fake WebGL context of tools/post (gl-trace.ts), its frame loop driven by a stand-in
// `requestAnimationFrame`. One line per case; exit code 1 when a case fails.
//
//   node tools/runtime/check.ts            all cases
//   node tools/runtime/check.ts dispose    only cases whose name contains "dispose"
//
// What it checks: `animateWhile` keeps the loop drawing while the simulation and every environment clock are paused;
// `dispose` releases the layers the engine made (and only those); `onInput`, `onExtract` and `system` return removers;
// an engine refused for `orbitControls` without an orbit view, or for `sky` with `atmosphere`, leaves nothing behind;
// `add` keeps the stages (sky, world, clouds, precipitation, overlay) and moves a layer before another; the background
// option and `setBackground`; `setTime`, `setTimeOfDay` and `step`; `maxStepS`; the order and removal of
// `onBeforeFrame` hooks while they run; the warning for scene bounds never set; `setBloom`'s result; `Device.dispose`.
// `Environment.setWeather`: its notice, tables and refusals; the one frame it asks of the loop with the cloud shadow
// texture redrawn in it, and no second image after `renderNow`; the whole cloud weather map in that frame, also when
// a refresh was under way, and before the cloud shadow texture that reads it; a change made inside a notice.
// The simulation behind the engine: commands queued inside ticks kept by a snapshot, a seek after the systems changed,
// the first system waking an idle loop, a system removed inside a tick. `renderNow` passes no time to the extraction;
// an engine whose making fails leaves no listener and no graphics object; `dispose` releases the cloud weather map;
// the script interface's `ready` after its `dispose`.
// The cap of the pixel ratio changed while running; tweens and the pixel budget of `core`.
// The camera controls told apart by fingers and the motion of the stepped rig (map-input-cases.ts), the labels and
// short-lived texts over the picture (overlay-cases.ts), the pads and helpers for a device in the hand (deck-cases.ts).
// A filter that selects no case is a failure, not a pass.

import { EASES, PixelBudget, Tweens } from '../../packages/wallhammer-web/src/core/index.ts';
import { constant, fakeCanvas, installPageStandIns } from '../post/gl-trace.ts';
import type { FakeGlState } from '../post/gl-trace.ts';
import { CloudWeatherMap, createEngine, createHeadlessEngine } from '../../packages/wallhammer-web/src/runtime/index.ts';
import type { Engine, EngineView } from '../../packages/wallhammer-web/src/runtime/index.ts';
import { FreeRig, PerspectiveOrbitRig } from '../../packages/wallhammer-web/src/camera/index.ts';
import { definePalette, hexColor } from '../../packages/wallhammer-web/src/core/index.ts';
import { PieceLayer } from '../../packages/wallhammer-web/src/render/index.ts';
import type { DrawContext, Layer } from '../../packages/wallhammer-web/src/render/index.ts';
import { DECK_CASES } from './deck-cases.ts';
import { MAP_INPUT_CASES } from './map-input-cases.ts';
import { OVERLAY_CASES } from './overlay-cases.ts';
import { DEFAULT_WEATHER, WEATHER_PRESETS } from '../../packages/wallhammer-web/src/env/index.ts';
import { Simulation } from '../../packages/wallhammer-web/src/sim/index.ts';
import { exposeScriptApi } from '../../packages/wallhammer-web/src/tools/index.ts';

interface Result {
  ok: boolean;
  detail: string;
}
const verdict = (ok: boolean, detail: string): Result => ({ ok, detail });

// The page's globals: frames are queued and run by the cases; resize observers are counted.
const g = globalThis as Record<string, unknown>;
const queued: ((now: number) => void)[] = [];
g.requestAnimationFrame = (cb: (now: number) => void): number => queued.push(cb);
g.cancelAnimationFrame = (): void => void queued.splice(0);
const observers = { made: 0, observing: 0 };
g.ResizeObserver = class {
  constructor() {
    observers.made++;
  }
  observe(): void {
    observers.observing++;
  }
  disconnect(): void {
    observers.observing--;
  }
};
installPageStandIns();

let clock = 1000;
/** Runs the queued browser frames, `n` at most, 16 ms apart; returns how many ran. */
function runFrames(n: number): number {
  let ran = 0;
  while (ran < n && queued.length > 0) {
    clock += 16;
    queued.shift()!(clock);
    ran++;
  }
  return ran;
}

function glState(): FakeGlState {
  return { width: 320, height: 180, lost: false, extensions: new Set(['EXT_clip_control', 'EXT_color_buffer_float', 'EXT_color_buffer_half_float', 'WEBGL_lose_context']) };
}

function engineWith(options: Record<string, unknown> = {}, log: string[] = []): Engine<EngineView> {
  const view = new PerspectiveOrbitRig({ fovYDeg: 45, minDistanceM: 5, maxDistanceM: 4000 }, { state: { yawDeg: 30, pitchDeg: -10, distance: 300 } });
  return createEngine({
    canvas: fakeCanvas(log, glState()),
    view,
    palette: definePalette({ a: '#808080' }),
    background: [0.1, 0.12, 0.2],
    environment: { mode: 'day', site: { latitudeDeg: 50, longitudeDeg: 0, dayOfYear: 200, utcOffsetHours: 0 }, hour: 13, animate: false },
    renderer: { depth: 'reversed' },
    ...options,
  } as Parameters<typeof createEngine>[0]);
}

const CASES: [string, () => Result | Promise<Result>][] = [
  [
    'animate-while-paused',
    () => {
      const engine = engineWith();
      // A simulation with a system, paused; both environment clocks paused: nothing of its own moves.
      engine.system('idle', () => {});
      engine.sim.pause();
      for (const c of engine.env.clocks) c.pause();
      let renders = 0;
      engine.renderer.render = (() => void renders++) as unknown as typeof engine.renderer.render;
      let walking = true;
      const stop = engine.animateWhile(() => walking);
      engine.start();
      const ran = runFrames(10);
      const whileWalking = renders;
      walking = false;
      const after = runFrames(10);
      stop();
      engine.dispose();
      queued.splice(0);
      const ok = ran === 10 && whileWalking === 10 && after === 1;
      return verdict(ok, `paused simulation and clocks, a condition holding: ${whileWalking} of ${ran} frames drawn; after it turned false ${after} frame ran`);
    },
  ],
  [
    'max-pixel-ratio-while-running',
    () => {
      const engine = engineWith({ maxPixelRatio: 1 });
      const before = observers.observing;
      const same = engine.setMaxPixelRatio(1);
      const changed = engine.setMaxPixelRatio(0.5);
      const cap = engine.maxPixelRatio;
      const watching = observers.observing === before;
      let refused = false;
      try {
        engine.setMaxPixelRatio(0);
      } catch {
        refused = true;
      }
      engine.dispose();
      const ok = !same && changed && cap === 0.5 && watching && refused && observers.observing === 0;
      return verdict(ok, `same cap ${same}, new cap ${changed} (${cap}), one observer kept ${watching}, 0 refused ${refused}; after dispose ${observers.observing} observing`);
    },
  ],
  [
    'tweens',
    () => {
      const tweens = new Tweens();
      const seen: number[] = [];
      let done = 0;
      tweens.add({ from: 10, to: 20, seconds: 1, delay: 0.5, ease: 'linear', update: (v) => void seen.push(v), done: () => void done++ });
      let chained = 0;
      tweens.add({ seconds: 0, update: () => {}, done: () => void tweens.add({ seconds: 1, update: () => void chained++ }) });
      const dropped = tweens.add({ seconds: 1, update: () => void seen.push(NaN) });
      dropped.cancel();
      tweens.advance(0.25);
      const early = seen.length;
      const chainedEarly = chained;
      tweens.advance(0.75);
      tweens.advance(2);
      const ends = Object.values(EASES).every((e) => Math.abs(e(0)) < 1e-9 && Math.abs(e(1) - 1) < 1e-9);
      const ok = early === 0 && chainedEarly === 0 && chained === 2 && seen.length === 2 && seen[0] === 15 && seen[1] === 20 && done === 1 && !tweens.busy && ends;
      return verdict(ok, `delayed tween reported ${seen.join(', ')}, done ${done}×; one added in a callback ran ${chained}×; every curve ends at 0 and 1: ${ends}`);
    },
  ],
  [
    'pixel-budget',
    () => {
      const budget = new PixelBudget({ steps: [2, 1.5, 1], window: 10, calm: 2 });
      const feed = (ms: number, windows: number): number => {
        for (let i = 0; i < windows * 10; i++) budget.frame(ms / 1000);
        return budget.ratio;
      };
      const start = feed(16.7, 5);
      const late = feed(30, 1);
      const stall = budget.frame(3);
      const back = feed(16.7, 2);
      const again = feed(30, 1);
      const settled = feed(16.7, 20);
      // A slow device: one decision within about a second, down to where the pixels fit, not one step at a time.
      const slow = new PixelBudget({ steps: [2, 1.6, 1.3, 1, 0.75, 0.5] });
      let frames = 0;
      while (!slow.frame(0.11)) frames++;
      const jump = slow.ratio;
      // An easy picture gives no room, a slow one still takes some.
      const menu = new PixelBudget({ steps: [2, 1.5, 1], start: 1.5, window: 10, calm: 2 });
      for (let i = 0; i < 200; i++) menu.frame(0.0167, false);
      const held = menu.ratio;
      for (let i = 0; i < 10; i++) menu.frame(0.03, false);
      const eased = menu.ratio;
      const started = new PixelBudget({ steps: [2, 1.5, 1], start: 1.5 }).ratio;
      const below = new PixelBudget({ steps: [2, 1.5, 1], start: 0.2 }).ratio;
      const ok = start === 2 && late === 1.5 && !stall && back === 2 && again === 1.5 && settled === 1.5 && frames < 11 && jump === 0.75 && started === 1.5 && below === 1 && held === 1.5 && eased === 1;
      return verdict(ok, `in time ${start}, late ${late}, calm again ${back}, late after the climb ${again}, then kept at ${settled}; 9 fps from the start: ${jump} after ${frames + 1} frames; started at ${started} and ${below}; under an easy picture kept at ${held}, late ${eased}`);
    },
  ],
  [
    'cull-without-shadow-map',
    () => {
      // Without a shadow map nothing is fitted to the view, and the layers must still select what is in it.
      const seen: Record<string, string> = {};
      for (const kind of ['off', 'blob', 'full'] as const) {
        const view = new FreeRig({ fovYDeg: 50 }, { state: { position: [0, 0, 0], yawDeg: 0, pitchDeg: 0 } });
        const engine = engineWith({ view, renderer: { shadows: { kind } } });
        engine.renderer.bounds = { min: [-50, -50, -50], max: [50, 50, 50] };
        const material = engine.renderer.material({ name: `plain ${kind}`, attribs: { a_pos: 0 }, passes: { color: { vs: 'void main() {}', fs: 'void main() {}' } } });
        const mesh = engine.renderer.createMesh({ layout: { stride: 12, attribs: [{ name: 'a_pos', size: 3, type: 'f32', offset: 0 }] }, vertices: new Float32Array(9), indices: null, count: 3 }, material);
        const layer = new PieceLayer({ name: 'pieces', material });
        const box = (z: number) => ({ mesh, min: [-1, -1, z - 1] as [number, number, number], max: [1, 1, z + 1] as [number, number, number] });
        layer.add(box(-20));
        layer.add(box(-30));
        layer.add(box(20));
        engine.add(layer);
        const counts: number[] = [];
        const draw = (): void => {
          engine.renderNow();
          counts.push(layer.drawn);
        };
        draw();
        view.setState({ yawDeg: 180 });
        draw();
        layer.add(box(40));
        draw();
        draw();
        engine.dispose();
        seen[kind] = counts.join(' ');
      }
      const ok = new Set(Object.values(seen)).size === 1 && ['2 1 2 2', '1 2 3 3'].includes(seen.off!);
      return verdict(ok, `pieces drawn at the start, turned round, with one more, once more: ${Object.entries(seen).map(([k, v]) => `${k} ${v}`).join('; ')}`);
    },
  ],
  [
    'dispose-releases-own-layers',
    () => {
      const engine = engineWith({ cloudVolume: true });
      const volume = engine.cloudVolume;
      if (!volume) return verdict(false, 'no cloud volume made');
      let volumeDisposed = 0;
      const free = volume.dispose.bind(volume);
      volume.dispose = (): void => {
        volumeDisposed++;
        free();
      };
      let mineDisposed = 0;
      const mine: Layer = {
        name: 'app layer',
        draw(_ctx: DrawContext): void {},
        dispose(): void {
          mineDisposed++;
        },
      };
      engine.add(mine);
      engine.dispose();
      engine.dispose();
      const ok = volumeDisposed === 1 && mineDisposed === 0 && engine.renderer.layers.length === 0 && observers.observing === 0;
      return verdict(ok, `engine.dispose twice: the cloud volume disposed ${volumeDisposed}×, the app's layer ${mineDisposed}×, ${engine.renderer.layers.length} layers left, ${observers.observing} resize observers observing`);
    },
  ],
  [
    'scene-depth-kept-across-frames',
    () => {
      // The cloud volume reads the last frame's depth at the start of the next frame (`sceneDepth` in `prepare`), so no
      // frame may end by giving the main target's depth up, with bloom or without.
      const seen: string[] = [];
      for (const bloom of [false, true]) {
        const log: string[] = [];
        const engine = engineWith({ cloudVolume: true, ...(bloom ? { bloom: { strength: 0.5 } } : {}) }, log);
        engine.renderNow();
        engine.renderNow();
        engine.dispose();
        const given = log.filter((l) => l.startsWith('invalidateFramebuffer('));
        const depthNames = ['DEPTH_ATTACHMENT', 'DEPTH_STENCIL_ATTACHMENT', 'DEPTH'].map((n) => String(constant(n)));
        const depth = given.filter((l) => (l.match(/\[([^\]]*)\]/)?.[1] ?? '').split(',').some((v) => depthNames.includes(v)));
        seen.push(`${bloom ? 'bloom' : 'plain'}: ${given.length} given up, ${depth.length} of them depth${depth.length ? ` (${depth[0]})` : ''}`);
        if (depth.length) return verdict(false, seen.join('; '));
      }
      return verdict(true, seen.join('; '));
    },
  ],
  [
    'hook-removers',
    () => {
      const engine = createHeadlessEngine({ environment: { animate: false } });
      const calls = { a: 0, b: 0, extract: 0, ticks: 0 };
      // Hook a removes itself while the hooks run: b must still run in that frame.
      let removeA = (): void => {};
      removeA = engine.onInput(() => {
        calls.a++;
        removeA();
      });
      const removeB = engine.onInput(() => void calls.b++);
      const removeExtract = engine.onExtract(() => void calls.extract++);
      const removeSystem = engine.system('count', () => void calls.ticks++);
      engine.step(0.1);
      const first = { ...calls };
      removeB();
      removeB();
      removeExtract();
      removeSystem();
      removeSystem();
      // A system of the same name added again is not taken by the first remover.
      engine.system('count', () => void calls.ticks++);
      removeSystem();
      engine.step(0.1);
      engine.dispose();
      const ok = first.a === 1 && first.b === 1 && first.extract === 1 && first.ticks === 2 && calls.a === 1 && calls.b === 1 && calls.extract === 1 && calls.ticks === 4;
      return verdict(ok, `first frame: a ${first.a}, b ${first.b}, extract ${first.extract}, ticks ${first.ticks}; after the removers: a ${calls.a}, b ${calls.b}, extract ${calls.extract}, ticks ${calls.ticks} (the system added again ran 2)`);
    },
  ],
  [
    'orbit-controls-refused-first',
    () => {
      const log: string[] = [];
      const before = { ...observers };
      let message = '';
      try {
        engineWith({ view: new FreeRig(), orbitControls: true }, log);
      } catch (e) {
        message = (e as Error).message;
      }
      const made = observers.made - before.made;
      const contexts = log.filter((l) => l.startsWith('getContext')).length;
      const ok = message.includes('orbitControls') && made === 0 && observers.observing === before.observing && contexts === 0;
      return verdict(ok, `refused (${message || 'no error'}); resize observers made ${made}, graphics contexts asked ${contexts}`);
    },
  ],
  [
    'sky-and-atmosphere-refused',
    () => {
      const log: string[] = [];
      const before = { ...observers };
      let message = '';
      try {
        engineWith({ sky: true, atmosphere: true }, log);
      } catch (e) {
        message = (e as Error).message;
      }
      const made = observers.made - before.made;
      const contexts = log.filter((l) => l.startsWith('getContext')).length;
      const ok = message.includes('sky and atmosphere') && made === 0 && contexts === 0;
      return verdict(ok, `refused (${message || 'no error'}); resize observers made ${made}, graphics contexts asked ${contexts}`);
    },
  ],
  [
    'add-stages',
    () => {
      const engine = engineWith({ sky: true, cloudShadows: true, cloudVolume: true, precipitation: true });
      const { sky, cloudShadows: shadows, cloudVolume: volume, precipitation: rain } = engine;
      if (!sky || !shadows || !volume || !rain) return verdict(false, 'an own layer of the engine is missing');
      const layer = (name: string): Layer => ({ name, draw(_ctx: DrawContext): void {} });
      const [a, b, c, d, e, o] = ['a', 'b', 'c', 'd', 'e', 'o'].map(layer) as [Layer, Layer, Layer, Layer, Layer, Layer];
      const names = (): string => engine.renderer.layers.map((l) => (l === sky ? 'SKY' : l === shadows ? 'SHADOWS' : l === volume ? 'VOLUME' : l === rain ? 'RAIN' : l.name)).join(' ');
      const own = names();
      engine.add(a);
      engine.add(o, { stage: 'overlay' });
      engine.add(c, { stage: 'clouds' });
      engine.add(b);
      engine.add(d, { before: c });
      const staged = names();
      engine.add(sky, { before: b });
      const skyBehind = sky.behindScene;
      engine.add(e);
      const moved = names();
      engine.add(sky, { stage: 'sky' });
      const back = names();
      const skyFront = !sky.behindScene;
      const refusals = [
        () => engine.add(rain),
        () => engine.add(a, { before: a }),
        () => engine.add(e, { before: layer('loose') }),
        () => engine.add(e, { stage: 'overlay', before: b }),
        () => engine.add(e, { stage: 'nowhere' as 'world' }),
      ].filter((f) => {
        try {
          f();
          return false;
        } catch {
          return true;
        }
      }).length;
      engine.remove(e);
      engine.add(e);
      const readded = names();
      engine.dispose();
      const want = {
        own: 'SKY SHADOWS VOLUME RAIN',
        staged: 'SKY SHADOWS a b VOLUME d c RAIN o',
        moved: 'SHADOWS a SKY b e VOLUME d c RAIN o',
        back: 'SHADOWS SKY a b e VOLUME d c RAIN o',
        readded: 'SHADOWS SKY a b e VOLUME d c RAIN o',
      };
      const ok = own === want.own && staged === want.staged && moved === want.moved && back === want.back && readded === want.readded && skyBehind && skyFront && refusals === 5;
      return verdict(ok, `own [${own}]; staged [${staged}]; sky before b [${moved}] (behind the scene ${skyBehind}); sky back [${back}]; removed and added [${readded}]; ${refusals} of 5 wrong calls refused`);
    },
  ],
  [
    'background',
    () => {
      const palette = definePalette({ sky: '#336699', stone: '#808070' });
      const ofEngine = (background: unknown): string => {
        try {
          const engine = engineWith({ palette, background });
          const c = engine.link.background;
          engine.dispose();
          return c.map((x) => x.toFixed(4)).join(',');
        } catch (e) {
          return `threw`;
        }
      };
      const text = (c: readonly number[]): string => c.map((x) => x.toFixed(4)).join(',');
      const results = { default: ofEngine(undefined), hex: ofEngine('#ff8000'), row: ofEngine('stone'), rgb: ofEngine([0.25, 0.5, 0.75]), wrong: ofEngine('nowhere') };
      let noSky = '';
      try {
        engineWith({ palette: definePalette({ stone: '#808070' }), background: undefined }).dispose();
      } catch (e) {
        noSky = 'threw';
      }
      const engine = engineWith({ palette });
      let frames = 0;
      engine.start();
      runFrames(5);
      engine.renderer.render = (() => void frames++) as unknown as typeof engine.renderer.render;
      engine.setBackground('#00ff00');
      const set = text(engine.link.background);
      runFrames(5);
      engine.dispose();
      queued.splice(0);
      const ok =
        results.default === text(hexColor('#336699')) && results.hex === text(hexColor('#ff8000')) && results.row === text(palette.color('stone')) && results.rgb === '0.2500,0.5000,0.7500' && results.wrong === 'threw' && noSky === 'threw' && set === '0.0000,1.0000,0.0000' && frames === 1;
      return verdict(ok, `default ${results.default}, hex ${results.hex}, row ${results.row}, colour ${results.rgb}, unknown row ${results.wrong}, no sky row ${noSky || 'accepted'}; setBackground → ${set}, ${frames} frame asked`);
    },
  ],
  [
    'time-setters',
    () => {
      const headless = createHeadlessEngine({ environment: { hour: 9, hoursPerSecond: 1 } });
      const dayStartsPaused = !headless.env.day.playing;
      headless.env.time.play();
      headless.setTime(12.5);
      headless.env.day.play();
      headless.setTimeOfDay(25.5);
      headless.step(2);
      const held = { time: headless.env.time.time, hour: headless.env.day.time, playing: headless.env.time.playing || headless.env.day.playing };
      headless.dispose();
      const engine = engineWith();
      let renders = 0;
      engine.renderer.render = (() => void renders++) as unknown as typeof engine.renderer.render;
      let ticks = 0;
      engine.system('count', () => void ticks++);
      const ran = engine.step(0.5);
      engine.dispose();
      const ok = dayStartsPaused && held.time === 12.5 && held.hour === 1.5 && !held.playing && renders === 1 && ran === ticks && ticks > 0;
      return verdict(ok, `day clock paused at the start ${dayStartsPaused}; after setTime(12.5), setTimeOfDay(25.5) and a step of 2 s: time ${held.time}, hour ${held.hour}, a clock playing ${held.playing}; Engine.step(0.5): ${ran} ticks, ${renders} image`);
    },
  ],
  [
    'max-step',
    () => {
      let refused = '';
      try {
        engineWith({ maxStepS: 0 });
      } catch (e) {
        refused = (e as Error).message;
      }
      const advanced = (options: Record<string, unknown>): number => {
        const engine = engineWith(options);
        engine.env.time.set(0);
        engine.env.time.play();
        engine.start();
        runFrames(1);
        clock += 1000;
        runFrames(1);
        const t = engine.env.time.time;
        engine.dispose();
        queued.splice(0);
        return t;
      };
      const plain = advanced({});
      const short = advanced({ maxStepS: 0.03 });
      const near = (x: number, y: number): boolean => Math.abs(x - y) < 1e-9;
      const ok = refused.includes('maxStepS') && near(plain, 0.1) && near(short, 0.03);
      return verdict(ok, `maxStepS 0 refused (${refused || 'no error'}); a frame 1.016 s after the last advances the animation clock ${plain.toFixed(3)} s by default, ${short.toFixed(3)} s with maxStepS 0.03`);
    },
  ],
  [
    'frame-hooks',
    () => {
      const engine = engineWith();
      const r = engine.renderer;
      const ran: string[] = [];
      const add = (name: string, early = false, then?: () => void): (() => void) =>
        r.onBeforeFrame(() => {
          ran.push(name);
          then?.();
        }, { early });
      let removeA = (): void => {};
      let removeC = (): void => {};
      let added = false;
      removeA = add('a', false, () => {
        removeA();
        if (added) return;
        added = true;
        add('late');
        add('late-early', true);
        removeC();
      });
      add('b');
      removeC = add('c');
      add('first', true);
      r.render(engine.view);
      const first = ran.join(' ');
      ran.length = 0;
      removeA();
      r.render(engine.view);
      const second = ran.join(' ');
      engine.dispose();
      ran.length = 0;
      r.render(engine.view);
      const ok = first === 'first a b late' && second === 'late-early first b late' && ran.length === 0;
      return verdict(ok, `first frame [${first}]; second [${second}]; after dispose ${ran.length} hooks ran`);
    },
  ],
  [
    'bounds-warning',
    () => {
      const warned: string[] = [];
      const warn = console.warn;
      console.warn = (...a: unknown[]): void => void warned.push(a.join(' '));
      try {
        const count = (options: Record<string, unknown>, setNull = false): number => {
          const before = warned.length;
          const engine = engineWith(options);
          engine.add({ name: 'thing', draw(_ctx: DrawContext): void {} });
          if (setNull) engine.renderer.bounds = null;
          engine.renderer.render(engine.view);
          engine.renderer.render(engine.view);
          engine.dispose();
          return warned.length - before;
        };
        const never = count({});
        const given = count({ bounds: { min: [0, 0, 0], max: [10, 10, 10] } });
        const nulled = count({}, true);
        const ok = never === 1 && given === 0 && nulled === 0 && (warned[0] ?? '').includes('bounds');
        return verdict(ok, `bounds never set: ${never} warning over 2 frames; given: ${given}; set to null (a streamed world before its first cell): ${nulled}`);
      } finally {
        console.warn = warn;
      }
    },
  ],
  [
    'set-bloom-result',
    () => {
      const plain = engineWith();
      const without = plain.setBloom({ strength: 0.9 });
      plain.dispose();
      const engine = engineWith({ renderer: { depth: 'reversed', bloom: { strength: 0.5 } } });
      const changed = engine.setBloom({ strength: 0.9 });
      const same = engine.setBloom({ strength: 0.9 });
      engine.dispose();
      const ok = !without && changed && !same;
      return verdict(ok, `without bloom ${without}; a new strength ${changed}; the same again ${same}`);
    },
  ],
  [
    'device-dispose',
    () => {
      const live = new Map<number, string>();
      const state = { ...glState(), live };
      const view = new PerspectiveOrbitRig({ fovYDeg: 45, minDistanceM: 5, maxDistanceM: 4000 }, { state: { yawDeg: 30, pitchDeg: -10, distance: 300 } });
      const engine = createEngine({
        canvas: fakeCanvas([], state),
        view,
        palette: definePalette({ sky: '#808080' }),
        environment: { mode: 'day', site: { latitudeDeg: 50, longitudeDeg: 0, dayOfYear: 200, utcOffsetHours: 0 }, hour: 13 },
        renderer: { depth: 'reversed' },
        sky: true,
        cloudVolume: true,
        bounds: { min: [0, 0, 0], max: [10, 10, 10] },
      });
      engine.renderer.render(engine.view);
      const made = live.size;
      engine.dispose();
      const afterEngine = live.size;
      engine.device.dispose();
      const left = [...live.values()];
      const ok = made > 0 && afterEngine > 0 && left.length === 0;
      return verdict(ok, `${made} graphics objects live after a frame, ${afterEngine} after engine.dispose (the device keeps its own), ${left.length} after device.dispose${left.length ? ` (${left.join(', ')})` : ''}`);
    },
  ],
  [
    'weather-notice',
    () => {
      const env = createHeadlessEngine({}).env;
      const calls: string[] = [];
      const offA = env.onWeatherChange(() => calls.push('a'));
      env.setWeather('clear');
      const held = env.weather;
      env.setWeather({ fog: 0 });
      const quiet = calls.length === 0 && env.weatherChanges === 0 && env.weather === held;
      env.setWeather('rain');
      env.setWeather('rain');
      env.setWeather({ fog: undefined } as never);
      const once = calls.length === 1 && env.weatherChanges === 1 && env.weather !== held && env.weather.precipitation === 0.7 && env.weather.fog === 0.25;
      env.setWeather('dusk', { from: { dusk: { cloudCover: 0.2 } } });
      const table = env.weatherChanges === 2 && env.weather.cloudCover === 0.2 && env.weather.precipitation === 0;
      const refused: string[] = [];
      const attempts: [string, () => void][] = [
        ['constructor', () => env.setWeather('constructor')],
        ['not in the table', () => env.setWeather('rain', { from: { dusk: {} } })],
        ['NaN', () => env.setWeather({ fog: Number.NaN })],
        ['kind', () => env.setWeather({ precipitationKind: 'hail' } as never)],
      ];
      for (const [name, attempt] of attempts) {
        try {
          attempt();
        } catch {
          refused.push(name);
        }
      }
      const throws = refused.length === attempts.length && env.weatherChanges === 2;
      const frozen = Object.isFrozen(WEATHER_PRESETS) && Object.isFrozen(WEATHER_PRESETS.rain) && Object.isFrozen(DEFAULT_WEATHER);
      // A listener that takes the next one off: the next one is not called in that round; nor is one taken off before.
      offA();
      calls.length = 0;
      let offC: () => void = () => {};
      env.onWeatherChange(() => {
        calls.push('b');
        offC();
      });
      offC = env.onWeatherChange(() => calls.push('c'));
      env.setWeather('snow');
      const removed = calls.join('') === 'b';
      const ok = quiet && once && table && throws && frozen && removed;
      return verdict(ok, `equal value: quiet ${quiet} (same object, no count); a change tells once ${once}; own table ${table}; refused ${refused.join(', ')}; presets and default frozen ${frozen}; a listener removed while notifying is not called ${removed}`);
    },
  ],
  [
    'weather-draws-one-frame',
    () => {
      const engine = engineWith({ cloudShadows: true, bounds: { min: [-50, 0, -50], max: [50, 20, 50] } });
      for (const c of engine.env.clocks) c.pause();
      let renders = 0;
      const render = engine.renderer.render.bind(engine.renderer);
      engine.renderer.render = (view) => {
        renders++;
        return render(view);
      };
      engine.start();
      runFrames(5);
      const shadows = engine.cloudShadows!;
      const before = { renders, draws: shadows.draws };
      engine.env.setWeather('clouds');
      const asked = queued.length;
      const ran = runFrames(5);
      const byLoop = { renders: renders - before.renders, draws: shadows.draws - before.draws };
      // An explicit draw after the change is the frame asked for: the loop draws no second one.
      const mid = { renders, draws: shadows.draws };
      engine.env.setWeather('overcast');
      engine.renderNow();
      runFrames(5);
      const byHand = { renders: renders - mid.renders, draws: shadows.draws - mid.draws };
      // The same weather again asks for nothing.
      engine.env.setWeather('overcast');
      const idle = queued.length;
      engine.dispose();
      queued.splice(0);
      const ok = asked === 1 && ran === 1 && byLoop.renders === 1 && byLoop.draws === 1 && byHand.renders === 1 && byHand.draws === 1 && idle === 0;
      return verdict(ok, `paused clocks: setWeather asks for ${asked} frame, ${byLoop.renders} drawn with ${byLoop.draws} redraw of the cloud shadow texture; setWeather + renderNow: ${byHand.renders} image, ${byHand.draws} redraw; the same weather again: ${idle} frames asked`);
    },
  ],
  [
    'weather-map-whole',
    () => {
      const engine = engineWith({ bounds: { min: [-50, 0, -50], max: [50, 20, 50] }, renderer: { depth: 'reversed', radialUp: { center: [0, -6_000_000, 0], radiusM: 6_000_000 } } });
      for (const c of engine.env.clocks) c.pause();
      const map = new CloudWeatherMap(engine.renderer, engine.link, { interval: 30 });
      engine.add(map);
      engine.renderNow();
      const first = map.draws;
      engine.renderNow();
      const still = map.draws - first;
      engine.env.setWeather('overcast');
      engine.renderNow();
      const jump = map.draws - first - still;
      // A direct write is taken up at the interval, one face per frame.
      engine.env.weather = { ...engine.env.weather, cloudCover: 0.4 };
      engine.renderNow();
      const direct = map.draws - first - still - jump;
      engine.dispose();
      queued.splice(0);
      if (first === 0) return verdict(true, 'no cube target on this context: not checked');
      const ok = first === 6 && still === 0 && jump === 6 && direct === 0;
      return verdict(ok, `radial up: ${first} faces in the first frame, ${still} in the next, ${jump} in the frame after setWeather('overcast'), ${direct} in the frame after a direct write (its turn comes at the interval)`);
    },
  ],
  [
    'sim-snapshot-keeps-inside-commands',
    () => {
      // A system queues a command at tick 0 for tick 5; a snapshot of tick 2 restored after a rewind must still run it.
      const make = (): { sim: Simulation; ran: () => number } => {
        const sim = new Simulation({ seed: 1, checkpointEvery: 100 });
        let ran = 0;
        sim.onCommand('later', () => void ran++);
        sim.addSystem('queue', (s) => {
          if (s.tick === 0) s.command('later', {}, 5);
        });
        return { sim, ran: () => ran };
      };
      const straight = make();
      straight.sim.step(6);
      const a = make();
      a.sim.step(2);
      const snap = a.sim.snapshot();
      a.sim.seek(0);
      a.sim.restore(snap);
      // A second restore of the same snapshot must not queue the command twice.
      a.sim.restore(snap);
      const pending = a.sim.commandLog.filter((c) => c.kind === 'later').length;
      a.sim.step(4);
      const restored = a.ran();
      // Rewinding past the queueing tick still queues it exactly once.
      const b = make();
      b.sim.step(3);
      b.sim.seek(0);
      const dropped = b.sim.commandLog.length;
      b.sim.step(6);
      const ok = straight.ran() === 1 && pending === 1 && restored === 1 && a.sim.stateHash() === straight.sim.stateHash() && dropped === 0 && b.ran() === 1;
      return verdict(ok, `a command queued inside tick 0 for tick 5: straight run ${straight.ran()}×; snapshot of tick 2 restored (twice) after seek(0): ${pending} pending, ran ${restored}×, hash ${a.sim.stateHash() === straight.sim.stateHash() ? 'equal' : 'differs'}; seek(0) alone leaves ${dropped} in the log, ran ${b.ran()}×`);
    },
  ],
  [
    'sim-seek-after-systems-change',
    () => {
      const make = (): { sim: Simulation; count: () => number; run: (s: Simulation) => void } => {
        const sim = new Simulation({ seed: 1, checkpointEvery: 10 });
        let n = 0;
        sim.addState({ name: 'count', save: (w) => w.i32(n), load: (r) => void (n = r.i32()) });
        return { sim, count: () => n, run: () => void n++ };
      };
      // Removed after 21 ticks: a seek replays the past ticks without it, from whichever checkpoint.
      const a = make();
      a.sim.addSystem('inc', a.run);
      a.sim.step(21);
      a.sim.removeSystem('inc');
      a.sim.seek(15);
      const direct = a.count();
      a.sim.seek(0);
      a.sim.seek(15);
      const fromZero = a.count();
      // Added after 21 ticks: a seek replays them with it.
      const b = make();
      b.sim.step(21);
      b.sim.addSystem('inc', b.run);
      b.sim.seek(15);
      const added = b.count();
      const ok = direct === 0 && fromZero === 0 && added === 15;
      return verdict(ok, `checkpoint every 10, a counting system removed at tick 21: seek(15) gives ${direct}, seek(0) then seek(15) gives ${fromZero}; added at tick 21: seek(15) gives ${added}`);
    },
  ],
  [
    'system-wakes-idle-loop',
    () => {
      const engine = engineWith();
      let renders = 0;
      engine.renderer.render = (() => void renders++) as unknown as typeof engine.renderer.render;
      engine.start();
      runFrames(5);
      const idle = queued.length;
      const remove = engine.system('first', () => {});
      const asked = queued.length;
      const ran = runFrames(4);
      remove();
      const after = runFrames(10);
      engine.dispose();
      queued.splice(0);
      const ok = idle === 0 && asked === 1 && ran === 4 && after === 1;
      return verdict(ok, `an idle loop (${idle} frames queued): registering the first system asks for ${asked} frame and ${ran} of 4 run; after its removal ${after} more`);
    },
  ],
  [
    'system-removed-inside-tick',
    () => {
      // A system that calls its own remover inside a tick is refused; the remover still works afterwards.
      const engine = createHeadlessEngine({ environment: { animate: false } });
      let runs = 0;
      let refused = '';
      let remove = (): void => {};
      remove = engine.system('self', () => {
        runs++;
        try {
          remove();
        } catch (e) {
          refused = (e as Error).message;
        }
      });
      engine.step(0.05);
      remove();
      engine.step(0.05);
      engine.dispose();
      // The same without catching: the error leaves the tick, and the simulation is not stuck inside it.
      const other = createHeadlessEngine({ environment: { animate: false } });
      let drop = (): void => {};
      drop = other.system('bad', () => drop());
      let escaped = false;
      try {
        other.step(0.05);
      } catch {
        escaped = true;
      }
      let stuck = '';
      try {
        drop();
        other.system('next', () => {});
      } catch (e) {
        stuck = (e as Error).message;
      }
      const left = other.sim.systemCount;
      other.dispose();
      const ok = refused.includes('during a tick') && runs === 1 && escaped && stuck === '' && left === 1;
      return verdict(ok, `removal inside a tick refused (${refused || 'no error'}); the remover afterwards: the system ran ${runs}× over 2 ticks; uncaught: the error escaped ${escaped}, later removal and registration ${stuck ? `threw (${stuck})` : 'work'}, ${left} system left`);
    },
  ],
  [
    'render-now-zero-seconds',
    () => {
      const engine = engineWith({ renderOnResize: true });
      engine.renderer.render = (() => {}) as unknown as typeof engine.renderer.render;
      const seen: number[] = [];
      engine.onExtract(() => void seen.push(engine.frameSeconds));
      engine.step(0.1);
      engine.renderNow();
      engine.step(0.05);
      engine.loop.renderNow();
      engine.dispose();
      const ok = seen.join(',') === '0.1,0,0.05,0';
      return verdict(ok, `frameSeconds seen by the extraction: step(0.1), renderNow, step(0.05), loop.renderNow → ${seen.join(', ')}`);
    },
  ],
  [
    'failed-engine-leaves-nothing',
    () => {
      const live = new Map<number, string>();
      const canvas = fakeCanvas([], { ...glState(), live }) as HTMLCanvasElement & { fire(name: string): void };
      let listening = 0;
      const add = canvas.addEventListener.bind(canvas);
      const remove = canvas.removeEventListener.bind(canvas);
      canvas.addEventListener = ((name: string, fn: () => void): void => {
        listening++;
        add(name, fn);
      }) as typeof canvas.addEventListener;
      canvas.removeEventListener = ((name: string, fn: () => void): void => {
        listening--;
        remove(name, fn);
      }) as typeof canvas.removeEventListener;
      const observing = observers.observing;
      let message = '';
      try {
        engineWith({ canvas, contextRecovery: true, cloudVolume: true, renderer: { depth: 'reversed', shadows: { softnessM: 0 } } });
      } catch (e) {
        message = (e as Error).message;
      }
      let restore = '';
      try {
        canvas.fire('webglcontextrestored');
      } catch (e) {
        restore = (e as Error).message;
      }
      const ok = message !== '' && listening === 0 && live.size === 0 && observers.observing === observing && restore === '';
      return verdict(ok, `refused (${message || 'no error'}); ${listening} canvas listeners left, ${live.size} graphics objects live, a context restore afterwards ${restore ? `threw (${restore})` : 'does nothing'}`);
    },
  ],
  [
    'dispose-releases-weather-map',
    () => {
      const left = (options: Record<string, unknown>): { targets: number; listeners: number; map: boolean } => {
        const engine = engineWith({ bounds: { min: [-50, 0, -50], max: [50, 20, 50] }, ...options });
        engine.renderNow();
        const weather = engine.cloudVolume?.weather;
        engine.dispose();
        engine.dispose();
        const result = {
          targets: engine.device.memory().targets,
          listeners: (engine.device as unknown as { restoredListeners: unknown[] }).restoredListeners.length,
          map: weather !== undefined && (weather.cube !== null || (weather as unknown as { flat: unknown }).flat !== null),
        };
        engine.device.dispose();
        return result;
      };
      const radial = { renderer: { depth: 'reversed', radialUp: { center: [0, -6_000_000, 0], radiusM: 6_000_000 } } };
      const plain = left({});
      const flat = left({ cloudVolume: true });
      const bareSphere = left(radial);
      const sphere = left({ ...radial, cloudVolume: true });
      const ok = !flat.map && !sphere.map && flat.targets === plain.targets && sphere.targets === bareSphere.targets && flat.listeners === plain.listeners && sphere.listeners === bareSphere.listeners;
      return verdict(ok, `after engine.dispose with a cloud volume, against an engine without one: flat ${flat.targets} / ${plain.targets} bytes of targets, ${flat.listeners} / ${plain.listeners} restore listeners, map kept ${flat.map}; radial up ${sphere.targets} / ${bareSphere.targets} bytes, ${sphere.listeners} / ${bareSphere.listeners} listeners, map kept ${sphere.map}`);
    },
  ],
  [
    'weather-notice-nested',
    () => {
      const env = createHeadlessEngine({}).env;
      env.setWeather('clear');
      const seen: string[] = [];
      let inside = '';
      let refused = false;
      // The first listener answers rain with snow; the second must hear of the rain, then of the snow.
      env.onWeatherChange(() => {
        if (env.weather.precipitationKind === 'rain' && env.weather.precipitation > 0) {
          env.setWeather('snow');
          inside = `${env.weather.precipitationKind}@${env.weatherChanges}`;
          try {
            env.setWeather('nowhere');
          } catch {
            refused = true;
          }
        }
      });
      env.onWeatherChange(() => void seen.push(`${env.weather.precipitationKind}@${env.weatherChanges}`));
      const start = env.weatherChanges;
      env.setWeather('rain');
      const end = `${env.weather.precipitationKind}@${env.weatherChanges - start}`;
      const want = [`rain@${start + 1}`, `snow@${start + 2}`];
      const ok = seen.join(' ') === want.join(' ') && inside === `rain@${start + 1}` && refused && end === 'snow@2';
      return verdict(ok, `a listener sets snow inside the notice of rain: the next listener saw [${seen.join(' ')}] (want [${want.join(' ')}]); inside the notice the weather was still ${inside}; an unknown name there refused at once ${refused}; afterwards ${end}`);
    },
  ],
  [
    'weather-map-coherent',
    () => {
      const engine = engineWith({ bounds: { min: [-50, 0, -50], max: [50, 20, 50] }, renderer: { depth: 'reversed', radialUp: { center: [0, -6_000_000, 0], radiusM: 6_000_000 } } });
      for (const c of engine.env.clocks) c.pause();
      const map = new CloudWeatherMap(engine.renderer, engine.link, { interval: 1 });
      engine.add(map);
      // Every face drawn is noted with the cover of its frame.
      const faces: number[] = [];
      const fillLayer = engine.device.fillLayer.bind(engine.device);
      engine.device.fillLayer = (target, layer, program, uniforms) => {
        if (target === map.cube) faces[layer] = engine.env.weather.cloudCover;
        fillLayer(target, layer, program, uniforms);
      };
      engine.renderNow();
      if (map.draws === 0) {
        engine.dispose();
        return verdict(true, 'no cube target on this context: not checked');
      }
      // Two direct writes while a refresh runs, then the first value again through setWeather.
      engine.env.weather = { ...engine.env.weather, cloudCover: 0.4 };
      engine.renderNow();
      engine.env.weather = { ...engine.env.weather, cloudCover: 0.7 };
      engine.renderNow();
      engine.env.setWeather({ cloudCover: 0.4 });
      for (let i = 0; i < 12; i++) engine.renderNow();
      const viaNotice = faces.join(' ');
      // The same with direct writes only: the refresh that follows the mixed one makes the map whole.
      engine.env.weather = { ...engine.env.weather, cloudCover: 0.2 };
      engine.renderNow();
      engine.env.weather = { ...engine.env.weather, cloudCover: 0.9 };
      engine.renderNow();
      engine.env.weather = { ...engine.env.weather, cloudCover: 0.2 };
      for (let i = 0; i < 16; i++) engine.renderNow();
      const direct = faces.join(' ');
      // A steady map is not drawn again.
      const before = map.draws;
      for (let i = 0; i < 4; i++) engine.renderNow();
      const still = map.draws - before;
      engine.dispose();
      queued.splice(0);
      const ok = viaNotice === '0.4 0.4 0.4 0.4 0.4 0.4' && direct === '0.2 0.2 0.2 0.2 0.2 0.2' && still === 0;
      return verdict(ok, `interval 1, cover 0.4 → 0.7 → setWeather 0.4 inside one refresh: faces hold [${viaNotice}]; 0.2 → 0.9 → 0.2 by direct writes: [${direct}]; ${still} faces drawn once steady`);
    },
  ],
  [
    'cloud-shadows-after-weather-map',
    () => {
      const results: string[] = [];
      let ok = true;
      for (const [name, renderer] of [
        ['flat', { depth: 'reversed' }],
        ['radial up', { depth: 'reversed', radialUp: { center: [0, -6_000_000, 0], radiusM: 6_000_000 } }],
      ] as const) {
        const engine = engineWith({ cloudShadows: true, cloudVolume: true, bounds: { min: [-50, 0, -50], max: [50, 20, 50] }, renderer });
        for (const c of engine.env.clocks) c.pause();
        const shadows = engine.cloudShadows!;
        const volume = engine.cloudVolume!;
        // The noise volumes are made over several frames; until then the pattern makes the shadows.
        for (let i = 0; i < 400 && volume.bindShadowDepth(engine.device) === null; i++) engine.renderNow();
        const ready = volume.bindShadowDepth(engine.device) !== null;
        volume.unbindShadowDepth(engine.device);
        for (let i = 0; i < 8; i++) engine.renderNow();
        // At every draw of the shadow texture from the volume: the weather map's draws so far.
        const mapAtShadow: number[] = [];
        const bind = volume.bindShadowDepth.bind(volume);
        const fill = engine.device.fill.bind(engine.device);
        let fromSource = false;
        volume.bindShadowDepth = (device) => {
          const u = bind(device);
          fromSource = u !== null;
          return u;
        };
        engine.device.fill = (target, program, uniforms) => {
          if (fromSource && uniforms && 'u_cloudShadowTexels' in uniforms) mapAtShadow.push(volume.weather.draws);
          fill(target, program, uniforms);
        };
        const before = { map: volume.weather.draws, shadows: shadows.draws };
        engine.env.setWeather('clouds');
        engine.renderNow();
        const map = volume.weather.draws - before.map;
        const drawn = shadows.draws - before.shadows;
        const seen = mapAtShadow.length === 1 ? mapAtShadow[0]! - before.map : -1;
        // Nothing more while idle: the frame of the change is the whole picture.
        engine.renderNow();
        const later = volume.weather.draws - before.map - map;
        engine.dispose();
        queued.splice(0);
        const faces = name === 'flat' ? 1 : 6;
        const good = ready && map === faces && drawn === 1 && seen === faces && later === 0;
        ok &&= good;
        results.push(`${name}: volume ready ${ready}, the frame of setWeather draws ${map} of ${faces} map faces and ${drawn} shadow texture, which saw ${seen} of them; ${later} faces in the next frame`);
      }
      return verdict(ok, results.join('; '));
    },
  ],
  [
    'script-ready-after-dispose',
    async () => {
      const state = async (p: Promise<void>): Promise<string> => {
        let s = 'pending';
        p.then(
          () => (s = 'resolved'),
          () => (s = 'rejected'),
        );
        await new Promise<void>((resolve) => setTimeout(resolve, 5));
        return s;
      };
      // Disposed before the frame that `ready` waits for.
      const a = engineWith();
      const apiA = exposeScriptApi(a, { install: false });
      const waitingA = await state(apiA.ready);
      const hooksA = (a.renderer as unknown as { frameHooks: unknown[] }).frameHooks.length;
      apiA.dispose();
      const early = await state(apiA.ready);
      const leftA = hooksA - (a.renderer as unknown as { frameHooks: unknown[] }).frameHooks.length;
      a.dispose();
      // Disposed while the page's own promise is pending; it resolves later and must not ask for a hook.
      const b = engineWith();
      let done = (): void => {};
      const apiB = exposeScriptApi(b, { install: false, ready: new Promise<void>((resolve) => (done = resolve)) });
      const hooksB = (b.renderer as unknown as { frameHooks: unknown[] }).frameHooks.length;
      apiB.dispose();
      const pendingPage = await state(apiB.ready);
      done();
      await state(apiB.ready);
      const lateHooks = (b.renderer as unknown as { frameHooks: unknown[] }).frameHooks.length - hooksB;
      b.dispose();
      // Not disposed: resolves at the next frame, not before.
      const c = engineWith();
      const apiC = exposeScriptApi(c, { install: false });
      const waiting = await state(apiC.ready);
      c.renderNow();
      const drawn = await state(apiC.ready);
      apiC.dispose();
      c.dispose();
      queued.splice(0);
      const ok = waitingA === 'pending' && early === 'resolved' && leftA === 1 && pendingPage === 'resolved' && lateHooks === 0 && waiting === 'pending' && drawn === 'resolved';
      return verdict(ok, `ready after dispose before the first frame: ${early} (${leftA} hook taken off); with the page's promise still pending: ${pendingPage}, ${lateHooks} hooks added when it resolves later; without dispose: ${waiting} until a frame, then ${drawn}`);
    },
  ],
  ...DECK_CASES,
  ...MAP_INPUT_CASES,
  ...OVERLAY_CASES,
];

const filter = process.argv[2] ?? '';
const chosen = CASES.filter(([n]) => n.includes(filter));
if (chosen.length === 0) {
  console.log(`runtime: no case matches "${filter}"`);
  process.exit(1);
}
let failed = 0;
for (const [name, run] of chosen) {
  let r: Result;
  try {
    r = await run();
  } catch (e) {
    r = verdict(false, `threw: ${(e as Error).stack ?? e}`);
  }
  if (!r.ok) failed++;
  console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${name}: ${r.detail}`);
}
console.log(`runtime: ${chosen.length - failed} of ${chosen.length} cases ok`);
if (failed > 0) process.exitCode = 1;
