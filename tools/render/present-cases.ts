// Cases of `check:render` for the pass that shows the picture (`RendererOptions.present`, `Renderer.setPresentPass`)
// and for a picture seen in its pixels, on the fake WebGL context of tools/post:
//   - `present-once-a-frame`: asked, bound and drawn once per image (`renderNow`, `step`, before the scene has
//     bounds), never in the `data` mode nor after it was taken out; without the option no offscreen target is made and
//     nothing is asked.
//   - `present-after-bloom`: with bloom the glow's composite goes into a target of its own and the pass draws that to
//     the canvas, last; the grade is applied once, by the first of the two; with strength 0 the pass alone draws.
//   - `present-scene-depth`: `sceneDepth` inside `bind` leaves the picture on unit 0 for the draw.
//   - `present-dispose`: `Engine.dispose` disposes the pass the option made, once, and no other; frames drawn
//     afterwards are plain; a resize leaves no target behind.
//   - `present-restore`: nothing is asked while the context is lost; after the restore the same pass shows the frames,
//     alone and after bloom, and as many objects live as before.
//   - `palette-dither`: a colour of the list shows as itself on every pixel; dither 0 takes the nearest; a colour
//     between two is mixed in the right share and only from those two; no jump of the pattern half way; refusals.
//   - `palette-pass`: the uniforms it sets, one program per kind, the list changed while running.
//   - `ink-depth` and `ink-pass`: the distance read from each projection, the depth copy, updates and restore.
//   - `pixel-size`: ratios and budget steps are whole sizes, best first; a budget only lands on them.
//   - `pixel-canvas`: over several screens and sizes every drawn pixel covers a whole number of the screen's and the
//     canvas covers its parent; the ratio is told again when the screen's changes; `dispose` gives the styles back.

import { depthViewProj, sceneDepthMap } from '../../packages/wallhammer-web/src/base/index.ts';
import { DITHER_FADE_GLSL, DITHER_THRESHOLD_GLSL, PALETTE_DITHER_GLSL, PixelBudget, definePalette, paletteDitherColors, paletteDitherIndex, pixelSizeAt, pixelSizeRatio, pixelSizeSteps } from '../../packages/wallhammer-web/src/core/index.ts';
import { PerspectiveOrbitRig } from '../../packages/wallhammer-web/src/camera/index.ts';
import { FULLSCREEN_VS } from '../../packages/wallhammer-web/src/gpu/index.ts';
import type { Device, PresentPass, Program } from '../../packages/wallhammer-web/src/gpu/index.ts';
import { bindPixelSize } from '../../packages/wallhammer-web/src/platform/index.ts';
import { InkPass, PalettePass } from '../../packages/wallhammer-web/src/render/index.ts';
import { createEngine } from '../../packages/wallhammer-web/src/runtime/index.ts';
import type { Engine } from '../../packages/wallhammer-web/src/runtime/index.ts';
import { constant, fakeCanvas, installPageStandIns } from '../post/gl-trace.ts';
import type { FakeGlState } from '../post/gl-trace.ts';
import type { Result } from './result.ts';
import { fail, pass } from './result.ts';

/** A pass that writes what is asked of it between the calls of the context. */
class Probe implements PresentPass {
  disposed = 0;
  readDepth = false;
  private readonly made = new Map<boolean, Program>();
  private readonly device: Device;
  private readonly log: string[];
  constructor(device: Device, log: string[]) {
    this.device = device;
    this.log = log;
  }
  program(graded: boolean): Program {
    this.log.push(`probe.program(${graded})`);
    let p = this.made.get(graded);
    if (!p) this.made.set(graded, (p = this.device.program(`probe ${graded}`, FULLSCREEN_VS, `#version 300 es\n// ${graded}`)));
    return p;
  }
  bind(): void {
    this.log.push('probe.bind');
    if (this.readDepth) this.device.texture(1, this.device.sceneDepth());
  }
  done(): void {
    this.log.push('probe.done');
    if (this.readDepth) this.device.texture(1, null);
  }
  dispose(): void {
    this.disposed++;
  }
}

interface Stand {
  engine: Engine<PerspectiveOrbitRig>;
  state: FakeGlState;
  log: string[];
  canvas: HTMLCanvasElement & { fire(name: string): void };
  /** The calls `f` makes. */
  calls(f: () => void): string[];
}

function stand(options: Record<string, unknown>, renderer: (log: string[]) => Record<string, unknown> = () => ({})): Stand {
  installPageStandIns();
  const log: string[] = [];
  const state: FakeGlState = { width: 320, height: 180, lost: false, live: new Map(), extensions: new Set(['EXT_color_buffer_float', 'EXT_color_buffer_half_float', 'WEBGL_lose_context']) };
  const canvas = fakeCanvas(log, state) as Stand['canvas'];
  const engine = createEngine({
    canvas,
    view: new PerspectiveOrbitRig({ fovYDeg: 45, minDistanceM: 5, maxDistanceM: 4000 }, { state: { yawDeg: 30, pitchDeg: -10, distance: 300 } }),
    palette: definePalette({ sky: '#808080' }),
    bounds: { min: [-10, 0, -10], max: [10, 10, 10] },
    contextRecovery: true,
    ...options,
    renderer: { shadows: { kind: 'off' }, ...renderer(log) },
  } as Parameters<typeof createEngine>[0]) as unknown as Engine<PerspectiveOrbitRig>;
  const calls = (f: () => void): string[] => {
    log.length = 0;
    f();
    return [...log];
  };
  return { engine, state, log, canvas, calls };
}

const count = (log: readonly string[], text: string): number => log.filter((l) => l.startsWith(text)).length;
const asked = (log: readonly string[]): string => `${count(log, 'probe.program')}/${count(log, 'probe.bind')}/${count(log, 'probe.done')}`;
const FRAMEBUFFER = constant('FRAMEBUFFER');

/** Every full-screen draw with the framebuffer it went to (`canvas` or the target's name) and whether the probe drew it. */
function draws(log: readonly string[]): { to: string; probe: boolean }[] {
  const out: { to: string; probe: boolean }[] = [];
  let to = '';
  let probe = false;
  for (const l of log) {
    const bound = l.match(/^bindFramebuffer\((\d+),(.*)\)$/);
    if (bound && Number(bound[1]) === FRAMEBUFFER) to = bound[2] === 'null' ? 'canvas' : bound[2]!;
    if (l === 'probe.bind') probe = true;
    if (l === 'probe.done') probe = false;
    if (l.startsWith('drawArrays(')) out.push({ to, probe });
  }
  return out;
}

function onceAFrame(): Result {
  const plain = stand({});
  const without = plain.calls(() => plain.engine.renderNow());
  const offscreen = count(without, 'createRenderbuffer') + draws(without).length;
  plain.engine.dispose();
  let probe!: Probe;
  const s = stand({ bounds: undefined }, (log) => ({ present: (d: Device) => (probe = new Probe(d, log)) }));
  const noBounds = asked(s.calls(() => s.engine.renderNow()));
  s.engine.renderer.bounds = { min: [-10, 0, -10], max: [10, 10, 10] };
  const now = s.calls(() => s.engine.renderNow());
  const stepped = asked(s.calls(() => void s.engine.step(0.1)));
  s.engine.renderer.mode = 'data';
  const data = s.calls(() => s.engine.renderNow());
  s.engine.renderer.mode = 'color';
  const same = s.engine.setPresentPass(probe);
  const taken = s.engine.setPresentPass(null);
  const after = s.calls(() => s.engine.renderNow());
  const back = s.engine.setPresentPass(probe);
  const again = asked(s.calls(() => s.engine.renderNow()));
  const shown = [data, after].every((l) => draws(l).length === 1 && draws(l)[0]!.to === 'canvas');
  s.engine.dispose();
  const ok = offscreen === 0 && noBounds === '1/1/1' && asked(now) === '1/1/1' && stepped === '1/1/1' && asked(data) === '0/0/0' && !same && taken && asked(after) === '0/0/0' && back && again === '1/1/1' && shown;
  const detail = `asked/bound/done per image: without bounds ${noBounds}, renderNow ${asked(now)}, step ${stepped}, data ${asked(data)}, taken out ${asked(after)}, put back ${again}; the images without it are plain copies ${shown}; without the option ${offscreen} offscreen buffers and copies`;
  return ok ? pass(detail) : fail(detail);
}

function afterBloom(): Result {
  const seen: string[] = [];
  let ok = true;
  for (const grade of [false, true]) {
    const s = stand(grade ? { grade: { exposure: 1, contrast: 1, saturation: 1, lift: [0, 0, 0], gamma: [1, 1, 1], gain: [1, 1, 1] } } : {}, (log) => ({ bloom: { strength: 0.5 }, present: (d: Device) => new Probe(d, log) }));
    const f = s.calls(() => s.engine.renderNow());
    const d = draws(f);
    const last = d[d.length - 1]!;
    const composite = d[d.length - 2]!;
    // The composite's target is none of the chain's: nothing else of the frame draws there.
    const own = d.filter((x) => x.to === composite.to).length === 1 && composite.to !== 'canvas' && !composite.probe;
    const toCanvas = d.filter((x) => x.to === 'canvas').length;
    const program = f.find((l) => l.startsWith('probe.program'));
    // The grade's uniforms are set once (three vec4), before the pass is asked to bind.
    const gradeSets = f.slice(0, f.indexOf('probe.bind')).filter((l) => l.startsWith('uniform4f(')).length;
    s.engine.setBloom({ strength: 0 });
    const off = s.calls(() => s.engine.renderNow());
    const offDraws = draws(off);
    const offProgram = off.find((l) => l.startsWith('probe.program'));
    s.engine.dispose();
    ok &&= last.to === 'canvas' && last.probe && own && toCanvas === 1 && asked(f) === '1/1/1' && program === 'probe.program(false)' && gradeSets === (grade ? 3 : 0) && offDraws.length === 1 && offDraws[0]!.probe && offProgram === `probe.program(${grade})`;
    seen.push(`${grade ? 'graded' : 'plain'}: ${d.length} draws, the composite into its own target ${own}, the pass last to the canvas ${last.probe && last.to === 'canvas'} (${program}, ${gradeSets} grade uniforms before it); strength 0: ${offDraws.length} draw, ${offProgram}`);
  }
  return ok ? pass(seen.join('; ')) : fail(seen.join('; '));
}

function sceneDepth(): Result {
  const seen: string[] = [];
  let ok = true;
  for (const bloom of [false, true]) {
    const s = stand({}, (log) => ({
      bloom,
      present: (d: Device) => {
        const p = new Probe(d, log);
        p.readDepth = true;
        return p;
      },
    }));
    for (const frame of ['first', 'second']) {
      const f = s.calls(() => s.engine.renderNow());
      // Unit 0 at the pass's draw: follow activeTexture and bindTexture.
      let unit = 0;
      const units: string[] = [];
      let source = '';
      let atDraw = '';
      let inPass = false;
      for (const l of f) {
        const a = l.match(/^activeTexture\((\d+)\)$/);
        if (a) unit = Number(a[1]) - constant('TEXTURE0');
        const b = l.match(/^bindTexture\(\d+,(.*)\)$/);
        if (b) units[unit] = b[1]!;
        if (l === 'probe.bind') {
          source = units[0]!;
          inPass = true;
        }
        if (inPass && l.startsWith('drawArrays(')) {
          atDraw = `${units[0] === source && source !== 'null'} ${units[1] !== undefined && units[1] !== 'null' && units[1] !== source}`;
          inPass = false;
        }
      }
      ok &&= atDraw === 'true true' && count(f, 'blitFramebuffer') >= 1;
      seen.push(`${bloom ? 'bloom' : 'plain'}, ${frame} frame: ${atDraw}`);
    }
    s.engine.dispose();
  }
  const detail = `the picture still on unit 0 and the depth on unit 1 at the draw: ${seen.join('; ')}`;
  return ok ? pass(detail) : fail(detail);
}

function disposes(): Result {
  let made!: Probe;
  const s = stand({}, (log) => ({ bloom: true, present: (d: Device) => (made = new Probe(d, log)) }));
  s.engine.renderNow();
  const live = s.state.live!.size;
  const bytes = s.engine.device.memory().targets;
  for (const [w, h] of [[400, 200], [320, 180]] as const) {
    s.state.width = w;
    s.state.height = h;
    s.engine.renderNow();
  }
  const same = s.state.live!.size === live && s.engine.device.memory().targets === bytes;
  const mine = new Probe(s.engine.device, s.log);
  s.engine.setPresentPass(mine);
  s.engine.renderNow();
  s.engine.dispose();
  s.engine.dispose();
  const view = s.engine.view;
  const after = s.calls(() => void s.engine.renderer.render(view));
  const plain = draws(after).length === 1 && draws(after)[0]!.to === 'canvas' && asked(after) === '0/0/0';
  s.engine.device.dispose();
  const left = s.engine.device.memory().targets;
  const ok = same && made.disposed === 1 && mine.disposed === 0 && plain && left === 0;
  const detail = `objects and bytes the same after two resizes ${same}; dispose twice: the option's pass disposed ${made.disposed}×, one handed over ${mine.disposed}×; a frame after it is a plain copy ${plain}; ${left} bytes of targets after the device's dispose`;
  return ok ? pass(detail) : fail(detail);
}

function restores(): Result {
  const seen: string[] = [];
  let ok = true;
  for (const bloom of [false, true]) {
    const s = stand({}, (log) => ({ bloom, present: (d: Device) => new Probe(d, log) }));
    s.engine.renderNow();
    const live = s.state.live!.size;
    const bytes = s.engine.device.memory().targets;
    s.state.lost = true;
    s.canvas.fire('webglcontextlost');
    const lost = asked(s.calls(() => s.engine.renderNow()));
    s.state.lost = false;
    s.state.live!.clear();
    s.canvas.fire('webglcontextrestored');
    const f = s.calls(() => s.engine.renderNow());
    const d = draws(f);
    const good = d[d.length - 1]!.probe && d[d.length - 1]!.to === 'canvas';
    const equal = s.engine.device.memory().targets === bytes;
    s.engine.dispose();
    ok &&= lost === '0/0/0' && asked(f) === '1/1/1' && good && equal && live > 0;
    seen.push(`${bloom ? 'after bloom' : 'alone'}: while lost ${lost}, after the restore ${asked(f)}, last draw to the canvas ${good}, bytes of targets as before ${equal}`);
  }
  return ok ? pass(seen.join('; ')) : fail(seen.join('; '));
}

function dither(): Result {
  const colors = paletteDitherColors([[0, 0, 0], [1, 1, 1], [0.8, 0.1, 0.1], [0.1, 0.2, 0.7], [0.45, 0.45, 0.45]]);
  const at = (i: number): [number, number, number] => [colors[i * 4]!, colors[i * 4 + 1]!, colors[i * 4 + 2]!];
  /** How often each colour shows over one tile. */
  const tile = (c: readonly number[], d: number): number[] => {
    const n = [0, 0, 0, 0, 0];
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) n[paletteDitherIndex(c[0]!, c[1]!, c[2]!, x, y, colors, d)]!++;
    return n;
  };
  for (const d of [0, 0.3, 0.75, 1]) for (let i = 0; i < 5; i++) if (tile(at(i), d)[i] !== 64) return fail(`colour ${i} of the list does not show as itself at dither ${d}: ${tile(at(i), d)}`);
  const between = (a: number, b: number, t: number): number[] => at(a).map((v, k) => v + (at(b)[k]! - v) * t);
  // Dither 0: the nearest alone.
  const near = tile(between(0, 4, 0.4), 0);
  if (near[0] !== 64) return fail(`dither 0 mixes: ${near}`);
  // Dither 1: the share of the higher place follows the way between the two, over the middle without a jump.
  let worst = 0;
  let last = 0;
  for (let k = 0; k <= 64; k++) {
    const n = tile(between(0, 4, k / 64), 1);
    if (n[1]! + n[2]! + n[3]! > 0) return fail(`a grey between two of the list shows a third: ${n}`);
    worst = Math.max(worst, Math.abs(n[4]! - k));
    if (n[4]! < last) return fail(`the share falls at ${k}/64: ${last} → ${n[4]}`);
    last = n[4]!;
  }
  // A pixel that shows the higher colour at one share shows it at every higher one, also over the middle.
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      let on = false;
      for (let k = 0; k <= 64; k++) {
        const c = between(0, 4, k / 64);
        const now = paletteDitherIndex(c[0]!, c[1]!, c[2]!, x, y, colors, 1) === 4;
        if (on && !now) return fail(`pixel ${x},${y} flips back at ${k}/64`);
        on = now;
      }
    }
  }
  // A lower dither mixes over a narrower band about the middle.
  const band = (d: number): number => Array.from({ length: 65 }, (_, k) => tile(between(0, 4, k / 64), d)).filter((n) => n[0]! > 0 && n[4]! > 0).length;
  const bands = [0, 0.3, 0.75, 1].map(band);
  if (!bands.every((b, i) => i === 0 || b > bands[i - 1]!)) return fail(`mixed steps of 65 at dither 0, 0.3, 0.75, 1: ${bands}`);
  const refused = [() => paletteDitherColors([]), () => paletteDitherColors(Array.from({ length: 65 }, () => [0, 0, 0] as const)), () => paletteDitherColors([[0, 2, 0]])].filter((f) => {
    try {
      f();
      return false;
    } catch {
      return true;
    }
  }).length;
  const oneMatrix = DITHER_FADE_GLSL.includes(DITHER_THRESHOLD_GLSL) && PALETTE_DITHER_GLSL.includes(DITHER_THRESHOLD_GLSL);
  const detail = `the list's colours show as themselves; a grey half way shares its tile within ${worst} of 64 pixels, rising without a flip; mixed steps of 65 at dither 0, 0.3, 0.75, 1: ${bands.join(', ')}; ${refused} of 3 bad lists refused; one matrix in both shaders ${oneMatrix}`;
  return worst <= 1 && refused === 3 && oneMatrix ? pass(detail) : fail(detail);
}

function palettePass(): Result {
  let look!: PalettePass;
  const s = stand({}, () => ({ present: (d: Device) => (look = new PalettePass(d, { colors: ['#000000', [1, 1, 1]] })) }));
  const sources = (l: readonly string[]): number => count(l, 'createProgram');
  s.engine.renderNow();
  const second = s.calls(() => s.engine.renderNow());
  const table = second.find((l) => l.startsWith('uniform4fv('));
  look.set({ colors: ['#000000', '#ff0000', '#ffffff'], dither: 0 });
  const changed = s.calls(() => s.engine.renderNow());
  let refused = 0;
  for (const bad of [{ dither: 2 }, { colors: [] }, { colors: ['red'] }, { colors: ['#123456'], dither: -1 }]) {
    try {
      look.set(bad);
    } catch {
      refused++;
    }
  }
  const kept = look.count === 3 && look.dither === 0;
  s.engine.dispose();
  const ok = sources(second) === 0 && sources(changed) === 0 && !!table?.includes('Float32Array[32]') && changed.some((l) => l.startsWith('uniform4fv(') && l.includes('Float32Array[48]')) && refused === 4 && kept;
  const detail = `no program made after the first frame or for a longer list; ${table?.split(',').pop()?.replace(')', '')} for two colours; ${refused} of 4 bad settings refused, the old ones kept ${kept}`;
  return ok ? pass(detail) : fail(detail);
}

function inkDepth(): Result {
  const s = stand({});
  s.engine.renderNow();
  const view = s.engine.view;
  const out: [number, number, number, number] = [0, 0, 0, 0];
  const eye = view.cornerRays()[0]!.origin;
  const forward = view.axes().forward;
  let error = 0;
  for (const mode of ['standard', 'reversed', 'logarithmic'] as const) {
    const { viewProj: m, logScale } = depthViewProj(view, mode, [0, 0, 0], 200, 0.1);
    const map = sceneDepthMap(mode, m, logScale, out);
    if (map !== out || map[0] !== (mode === 'reversed' ? 1 : mode === 'standard' ? 2 : 3)) return fail(mode + ' mapping');
    const [kind, a, b, scale] = map;
    for (const metres of [180, 300, 410]) {
      const p = eye.map((v, i) => v + metres * forward[i]!);
      const project = (i: number) => m[i]! * p[0]! + m[i+4]! * p[1]! + m[i+8]! * p[2]! + m[i+12]!;
      const z = project(2) / project(3);
      const depth = kind === 3 ? Math.log2(1 + metres) * logScale : kind === 1 ? z : (z + 1) / 2;
      const read = kind === 3 ? 2 ** (depth / scale) - 1 : b * scale / ((kind === 1 ? depth : depth * 2 - 1) - a);
      error = Math.max(error, Math.abs(read - metres));
    }
  }
  s.engine.dispose();
  const ortho = new Float32Array(16);
  ortho[15] = 1;
  for (const mode of ['standard', 'reversed', 'logarithmic'] as const) {
    if (sceneDepthMap(mode, ortho, 0, out).some((n) => n !== 0)) return fail(mode + ' retained a perspective coefficient');
  }
  const detail = 'three depth encodings, greatest distance error ' + error.toPrecision(3) + ' m, orthographic reset';
  return error < 0.01 ? pass(detail) : fail(detail);
}

function inkPass(): Result {
  let ink!: InkPass;
  const grade = { exposure: 1, contrast: 1, saturation: 1, lift: [0, 0, 0], gamma: [1, 1, 1], gain: [1, 1, 1] };
  const s = stand({ grade }, () => ({ depth: 'reversed', bloom: true, present: (d: Device) => (ink = new InkPass(d, { strength: 0, grain: 0.2 })) }));
  const frame = () => s.calls(() => s.engine.renderNow());
  frame();
  const noInk = frame();
  let refused = 0;
  for (const bad of [{ grain: NaN }, { color: '#12' }, { thickness: 5 }, { distanceFade: [80, 80] as const }, { strength: 1.1 }]) {
    try {
      ink.set({ strength: 1, ...bad });
    } catch {
      refused++;
    }
  }
  const kept = count(frame(), 'blitFramebuffer') === count(noInk, 'blitFramebuffer');
  ink.set({ strength: 0.7, thickness: 1.5, distanceFade: true, color: [0, 0, 0.1] });
  const on = frame();
  const copy = count(on, 'blitFramebuffer') === count(noInk, 'blitFramebuffer') + 1;
  const mapped = (trace: string[]) => trace.some((line) => /^uniform4f\([^,]+,3,0,0,0\./.test(line));
  s.engine.setBloom({ strength: 0 });
  frame();
  ink.set({ distanceFade: [80, 120] });
  const graded = frame();
  // Compare identical frames with the whole bloom chain in use on both sides of the loss.
  s.engine.setBloom({ strength: 0.5 });
  frame();
  const bytes = s.engine.device.memory().targets;
  s.state.lost = true;
  s.canvas.fire('webglcontextlost');
  s.state.lost = false;
  s.state.live!.clear();
  s.canvas.fire('webglcontextrestored');
  const restored = frame();
  const same = s.engine.device.memory().targets === bytes;
  const log = s.engine.renderer.depthMode === 'logarithmic' && [on, graded, restored].every(mapped);
  s.engine.dispose();
  const ok = refused === 5 && kept && copy && log && same && count(on, 'createProgram') + count(graded, 'createProgram') === 0;
  const detail = `${refused} refusals, settings kept ${kept}, one depth copy only with ink ${copy}, log fallback through bloom, grade and restore ${log}, same target bytes ${same}`;
  return ok ? pass(detail) : fail(detail);
}

function pixelSize(): Result {
  const steps = pixelSizeSteps(2.625, [6, 4, 5, 4]);
  const back = steps.map((r) => pixelSizeAt(2.625, r));
  const budget = new PixelBudget({ steps, window: 10, calm: 2 });
  const seen = new Set<number>();
  for (const ms of [40, 40, 16, 16, 16, 16, 30, 16, 90]) {
    for (let i = 0; i < 10; i++) budget.frame(ms / 1000);
    seen.add(2.625 / budget.ratio);
  }
  const whole = [...seen].every((k) => Math.abs(k - Math.round(k)) < 1e-9);
  let refused = 0;
  for (const f of [() => pixelSizeRatio(2, 0), () => pixelSizeRatio(2, 1.5), () => pixelSizeRatio(0, 2)]) {
    try {
      f();
    } catch {
      refused++;
    }
  }
  const ok = back.join() === '4,5,6' && steps.every((r, i) => i === 0 || r < steps[i - 1]!) && whole && seen.size > 1 && refused === 3;
  const detail = `sizes 6, 4, 5, 4 at 2.625 pixels per CSS pixel: steps for ${back.join(', ')}; a budget went through ${[...seen].map((k) => k.toFixed(3)).join(', ')} device pixels; ${refused} of 3 bad sizes refused`;
  return ok ? pass(detail) : fail(detail);
}

function pixelCanvas(): Result {
  installPageStandIns();
  const g = globalThis as unknown as { window: { devicePixelRatio: number; addEventListener: unknown; removeEventListener: unknown } };
  const kept = { ...g.window };
  const listeners = new Set<() => void>();
  g.window.addEventListener = (_: string, fn: () => void) => void listeners.add(fn);
  g.window.removeEventListener = (_: string, fn: () => void) => void listeners.delete(fn);
  try {
    let tried = 0;
    for (const dpr of [1, 1.5, 2, 2.625, 3, 3.5]) {
      for (const k of [1, 2, 3, 4, 5, 6, 7]) {
        for (const [w, h] of [[412, 892], [360.5, 740.25], [1280, 720]] as const) {
          g.window.devicePixelRatio = dpr;
          const canvas = { style: { width: '', height: '', imageRendering: '' }, parentElement: { getBoundingClientRect: () => ({ width: w, height: h }) } };
          let ratio = 0;
          const b = bindPixelSize(canvas as unknown as HTMLCanvasElement, { pixelSize: k, onRatio: (r) => (ratio = r) });
          for (const [css, edge] of [[canvas.style.width, w], [canvas.style.height, h]] as const) {
            // As `syncCanvasSize` rounds it.
            const drawn = Math.round(parseFloat(css) * ratio);
            const covered = parseFloat(css) * dpr;
            if (Math.abs(covered - drawn * k) > 1e-6 || covered < Math.round(edge * dpr) - 1e-6 || covered >= Math.round(edge * dpr) + k) return fail(`${edge} CSS pixels at ${dpr}, size ${k}: ${drawn} drawn pixels over ${covered}`);
          }
          b.dispose();
          if (canvas.style.width !== '' || canvas.style.imageRendering !== '') return fail('dispose leaves its styles');
          tried++;
        }
      }
    }
    g.window.devicePixelRatio = 2;
    const ratios: number[] = [];
    const canvas = { style: { width: '100%', height: '100%', imageRendering: '' }, parentElement: { getBoundingClientRect: () => ({ width: 400, height: 800 }) } };
    const b = bindPixelSize(canvas as unknown as HTMLCanvasElement, { pixelSize: 4, onRatio: (r) => void ratios.push(r) });
    const pixelated = canvas.style.imageRendering;
    const changes = [b.set(5), b.set(5)];
    g.window.devicePixelRatio = 3;
    for (const fn of listeners) fn();
    for (const fn of listeners) fn();
    b.dispose();
    const ok = pixelated === 'pixelated' && ratios.join() === '0.5,0.4,0.6' && changes.join() === 'true,false' && listeners.size === 0 && canvas.style.width === '100%';
    const detail = `${tried} screens, sizes and boxes: whole pixels over the whole parent; ratios told ${ratios.join(', ')} (size 4, size 5, another screen); after dispose ${listeners.size} listeners and the old styles`;
    return ok ? pass(detail) : fail(detail);
  } finally {
    Object.assign(g.window, kept);
  }
}

export const PRESENT_CASES: [string, () => Result][] = [
  ['present-once-a-frame', onceAFrame],
  ['present-after-bloom', afterBloom],
  ['present-scene-depth', sceneDepth],
  ['present-dispose', disposes],
  ['present-restore', restores],
  ['palette-dither', dither],
  ['palette-pass', palettePass],
  ['ink-depth', inkDepth],
  ['ink-pass', inkPass],
  ['pixel-size', pixelSize],
  ['pixel-canvas', pixelCanvas],
];
