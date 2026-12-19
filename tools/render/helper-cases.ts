// Cases of check:render for the helpers of 0.12.0 on the render side: a point light's own flicker phase and the CPU
// twin of the flicker (`PointLight.phase`, `pointLightFlicker` of core) read against the text of `<point-lights>`;
// the fade at the edge of the per-frame light selection and a light's importance (`PointLightSet.edgeFade`,
// `PointLight.importance`); the CPU twin of the display grade (`applyDisplayGrade` of core) against `GRADE_GLSL` and
// the uniforms the device hands the graded copy; `dispose` of the sky, atmosphere, cloud shadow and precipitation
// layers on the fake WebGL context of tools/post. The GLSL is compiled by the `shaders` compose service and on the GPU,
// not here; these cases evaluate its text line by line.

import { DEFAULT_DISPLAY_GRADE, applyDisplayGrade, pointLightFlicker } from '../../packages/wallhammer-web/src/core/index.ts';
import type { DisplayGrade } from '../../packages/wallhammer-web/src/core/index.ts';
import { definePalette } from '../../packages/wallhammer-web/src/core/index.ts';
import * as gpu from '../../packages/wallhammer-web/src/gpu/index.ts';
import { PointLightSet, pointLightsGlsl } from '../../packages/wallhammer-web/src/render/index.ts';
import type { PointLight, PointLightSetOptions, Renderer } from '../../packages/wallhammer-web/src/render/index.ts';
import { PerspectiveOrbitRig } from '../../packages/wallhammer-web/src/camera/index.ts';
import { createEngine } from '../../packages/wallhammer-web/src/runtime/index.ts';
import { fakeCanvas, installPageStandIns } from '../post/gl-trace.ts';
import type { FakeGlState } from '../post/gl-trace.ts';
import type { Result } from './result.ts';
import { fail, pass } from './result.ts';

/** A point light set on a stand-in renderer: the block's contents after every `update`. */
function lightSet(o: PointLightSetOptions = {}): { set: PointLightSet; block: () => Float32Array } {
  let last = new Float32Array(0);
  const includes = new Map<string, string>();
  const renderer = {
    includes,
    defineInclude: (name: string, glsl: string): void => void includes.set(name, glsl),
    device: { uniformBlock: () => ({ update: (d: Float32Array): void => void (last = d.slice()) }) },
  } as unknown as Renderer;
  return { set: new PointLightSet(renderer, o), block: () => last };
}

const light = (x: number, extra: Partial<PointLight> = {}): PointLight => ({ position: [x, 0, 0], color: [1, 1, 1], radius: 0.5, intensity: 1, ...extra });

/** The packed w of every selected light: phase + flicker, as the shader reads it. */
const packedW = (b: Float32Array, n: number): number[] => Array.from({ length: n }, (_, k) => b[k * 8 + 7]!);

/** A light's phase stays its own when another is removed; without one it is the index, as before. */
function lightPhase(): Result {
  const problems: string[] = [];
  const { set, block } = lightSet();
  const a = light(1, { flicker: 0.5 }), b = light(2, { flicker: 0.25 }), c = light(3, { flicker: 0.75 });
  set.addAll([a, b, c]);
  set.update(0, 0, 0);
  const before = packedW(block(), 3).join(',');
  if (before !== '0.5,1.25,2.75') problems.push(`no phase: ${before}, expected index + flicker 0.5,1.25,2.75`);
  set.remove(a);
  set.update(0, 0, 0);
  const shifted = packedW(block(), 2).join(',');
  if (shifted !== '0.25,1.75') problems.push(`no phase after a removal: ${shifted} (the index shifts, as before)`);
  const own = lightSet();
  const p = [light(1, { flicker: 0.5, phase: 10 }), light(2, { flicker: 0.25, phase: 20.9 }), light(3, { flicker: 0.75, phase: -4 })];
  own.set.addAll(p);
  own.set.update(0, 0, 0);
  const first = packedW(own.block(), 3).join(',');
  own.set.remove(p[0]!);
  own.set.update(0, 0, 0);
  const kept = packedW(own.block(), 2).join(',');
  if (first !== '10.5,20.25,-3.25' || kept !== '20.25,-3.25') problems.push(`own phases ${first}, after a removal ${kept}`);
  // What the shader makes of a negative phase: floor and fract give the phase and the flicker back.
  const w = -3.25;
  if (Math.floor(w) !== -4 || w - Math.floor(w) !== 0.75) problems.push('floor/fract of a negative phase');
  if (problems.length) return fail(problems.join('; '));
  return pass(`without a phase w = index + flicker (${before}; ${shifted} after removing the first); with phases ${first}, after removing the first ${kept} (fraction of a phase dropped, negative phases floor as the shader does)`);
}

/** The flicker's CPU twin equals the line of `<point-lights>` it mirrors, evaluated as written. */
function lightFlickerTwin(): Result {
  const glsl = pointLightsGlsl(4);
  const m = /float flick = (.+);\n/.exec(glsl);
  if (!m) return fail('no "float flick = …;" line in <point-lights>');
  if (!/float fl = fract\(b\.w\);/.test(glsl) || !/float fi = floor\(b\.w\);/.test(glsl) || !/float t = u_time\.x;/.test(glsl)) return fail('the flicker no longer reads fl = fract(b.w), fi = floor(b.w), t = u_time.x');
  const js = m[1]!.replace(/\bsin\(/g, 'Math.sin(');
  if (/[a-zA-Z_]\w*\(/.test(js.replace(/Math\.sin\(/g, ''))) return fail(`the flicker calls more than sin: ${m[1]}`);
  const shader = new Function('t', 'fi', 'fl', `return ${js};`) as (t: number, fi: number, fl: number) => number;
  let worst = 0;
  let count = 0;
  let lo = Infinity, hi = -Infinity;
  for (const flicker of [0, 0.25, 0.5, 0.75, 0.999, 1.5, -1]) {
    for (const phase of [0, 1, 7, 31, -5, 12.75]) {
      for (let i = 0; i < 64; i++) {
        const t = i * 0.173 + 0.01;
        // The block's w as the set packs it, then floor and fract as the shader splits it.
        const fl = Math.min(Math.max(flicker, 0), 0.999);
        const w = Math.floor(phase) + fl;
        const want = shader(t, Math.floor(w), w - Math.floor(w));
        const got = pointLightFlicker(t, phase, flicker);
        worst = Math.max(worst, Math.abs(got - want));
        if (fl > 0) {
          lo = Math.min(lo, (got - 1) / fl);
          hi = Math.max(hi, (got - 1) / fl);
        }
        count++;
      }
    }
  }
  if (worst > 1e-12) return fail(`twin and shader line differ by up to ${worst}`);
  if (lo < -1 - 1e-12 || hi > 0.3 + 1e-12) return fail(`(factor − 1) / flicker spans ${lo}…${hi}, the doc says −1…0.3`);
  return pass(`pointLightFlicker = "${m[1]}" at ${count} points (worst ${worst.toExponential(1)}); the factor stays within 1 − flicker … 1 + 0.3 · flicker`);
}

/** Brightness of each light (by its phase) in the block after an update; 0 for those not selected. */
function brightnessByPhase(b: Float32Array, count: number, n: number): number[] {
  const out = new Array<number>(count).fill(0);
  for (let k = 0; k < n; k++) out[Math.floor(b[k * 8 + 7]!)] = b[k * 8 + 4]!;
  return out;
}

/** With `edgeFade` the lights at the edge of the selection dim instead of popping; off, the block is as before. */
function lightEdgeFade(): Result {
  const problems: string[] = [];
  const make = (fade: number) => {
    const s = lightSet({ max: 4, edgeFade: fade });
    for (let i = 0; i < 10; i++) s.set.add(light(i + 1, { phase: i }));
    return s;
  };
  // Off: the colours are colour × intensity, the four nearest.
  const off = make(0);
  off.set.update(0, 0, 0);
  const hard = brightnessByPhase(off.block(), 10, off.set.count).join(',');
  if (hard !== '1,1,1,1,0,0,0,0,0,0') problems.push(`hard cut ${hard}`);
  // On, 2 m: scores 0, 1, 2, 3 against the best left out, 4: weights 1, 1, 1, 0.5.
  const on = make(2);
  on.set.update(0, 0, 0);
  const soft = brightnessByPhase(on.block(), 10, on.set.count).join(',');
  if (soft !== '1,1,1,0.5,0,0,0,0,0,0') problems.push(`edge fade 2 m ${soft}`);
  // As many lights as fit: no fade.
  const few = lightSet({ max: 16, edgeFade: 2 });
  for (let i = 0; i < 10; i++) few.set.add(light(i + 1, { phase: i }));
  few.set.update(0, 0, 0);
  if (brightnessByPhase(few.block(), 10, few.set.count).some((v) => v !== 1)) problems.push('a fade while every light fits');
  // The eye walks along the row: per step of 1 cm no light's brightness jumps (on), while the hard cut pops.
  let worstSoft = 0, worstHard = 0;
  let prevSoft = brightnessByPhase(on.block(), 10, on.set.count), prevHard = brightnessByPhase(off.block(), 10, off.set.count);
  for (let i = 1; i <= 800; i++) {
    const x = i * 0.01;
    on.set.update(x, 0, 0);
    off.set.update(x, 0, 0);
    const s = brightnessByPhase(on.block(), 10, on.set.count), h = brightnessByPhase(off.block(), 10, off.set.count);
    for (let j = 0; j < 10; j++) {
      worstSoft = Math.max(worstSoft, Math.abs(s[j]! - prevSoft[j]!));
      worstHard = Math.max(worstHard, Math.abs(h[j]! - prevHard[j]!));
    }
    prevSoft = s;
    prevHard = h;
  }
  if (worstSoft > 0.0101 || worstHard < 0.99) problems.push(`largest step of a light's brightness: with the fade ${worstSoft}, hard ${worstHard}`);
  // Importance: a far light that counts 20 m nearer is chosen before the near ones.
  const imp = lightSet({ max: 2 });
  imp.set.addAll([light(1, { phase: 0 }), light(2, { phase: 1 }), light(15, { phase: 2, importance: 20 })]);
  imp.set.update(0, 0, 0);
  const chosen = packedW(imp.block(), imp.set.count).map(Math.floor).join(',');
  if (chosen !== '2,0') problems.push(`with importance the selection is ${chosen}, expected 2,0`);
  if (problems.length) return fail(problems.join('; '));
  return pass(`off: ${hard} (as before); edge fade 2 m: ${soft}; no fade while all fit; eye walking 8 m in 1 cm steps: largest change of a light ${worstSoft.toFixed(4)} with the fade, ${worstHard} without; importance 20 m picks the light at 15 m first`);
}

/** The colour as the lines of `GRADE_GLSL` grade it, one statement at a time per channel, with the device's uniforms. */
function gradeByShaderText(glsl: string, rgb: readonly number[], U: Record<string, number[]>): number[] {
  const mix = (x: number, y: number, a: number): number => x * (1 - a) + y * a;
  let c = rgb.map((v) => v * U.u_gradeLift![3]!);
  for (const raw of glsl.split(';')) {
    const stmt = raw.trim();
    if (!stmt) continue;
    const m = /^c = (.+)$/s.exec(stmt);
    if (!m) throw new Error(`a statement of GRADE_GLSL is not "c = …": ${stmt}`);
    const js = m[1]!
      .replace(/dot\(c, vec3\(([^)]*)\)\)/g, (_s, w: string) => {
        const [a, b, d] = w.split(',').map((x) => x.trim());
        return `(c[0] * ${a} + c[1] * ${b} + c[2] * ${d})`;
      })
      .replace(/vec3\(/g, '(')
      .replace(/(u_grade\w+)\.rgb/g, 'U.$1[k]')
      .replace(/(u_grade\w+)\.w/g, 'U.$1[3]')
      .replace(/\bc\b(?!\[)/g, 'c[k]')
      .replace(/\bpow\(/g, 'Math.pow(')
      .replace(/\bmax\(/g, 'Math.max(');
    const f = new Function('c', 'U', 'k', 'mix', `return ${js};`) as (c: number[], U: Record<string, number[]>, k: number, mix: (x: number, y: number, a: number) => number) => number;
    c = [0, 1, 2].map((k) => f(c, U, k, mix));
  }
  return c.map((v) => Math.min(Math.max(v, 0), 1));
}

/** The display grade's CPU twin against the shader text and the uniforms the device sets for the graded copy. */
async function displayGradeTwin(): Promise<Result> {
  installPageStandIns();
  const problems: string[] = [];
  const gpuDefault = (gpu as unknown as { DEFAULT_DISPLAY_GRADE: DisplayGrade }).DEFAULT_DISPLAY_GRADE;
  if (JSON.stringify(gpuDefault) !== JSON.stringify(DEFAULT_DISPLAY_GRADE)) problems.push('the default grades of gpu and core differ');
  const grades: DisplayGrade[] = [
    DEFAULT_DISPLAY_GRADE,
    { exposure: 1.3, contrast: 1.2, saturation: 0.7, lift: [0.02, 0.01, 0.04], gamma: [1.1, 1, 0.9], gain: [1.05, 1, 0.95] },
    { exposure: 0.8, contrast: 0.85, saturation: 1.4, lift: [0, 0, 0], gamma: [0.0001, 2, 1], gain: [0.9, 1.1, 1] },
  ];
  const colours = [[0, 0, 0], [1, 1, 1], [0.18, 0.18, 0.18], [0.9, 0.2, 0.05], [0.02, 0.5, 0.97], [1.7, 0.6, -0.1]];
  let worst = 0;
  let cases = 0;
  for (const grade of grades) {
    // The uniforms the device sets for the graded copy, and the program's source, from a frame of an engine.
    const state: FakeGlState = { width: 64, height: 48, lost: false, extensions: new Set(['EXT_clip_control', 'EXT_color_buffer_float', 'EXT_color_buffer_half_float']) };
    const view = new PerspectiveOrbitRig({ fovYDeg: 50, minDistanceM: 1, maxDistanceM: 100 }, { state: { yawDeg: 0, pitchDeg: -20, distance: 10 } });
    const engine = createEngine({ canvas: fakeCanvas([], state), view, palette: definePalette({ a: '#808080' }), background: [0.1, 0.1, 0.1], renderer: { depth: 'reversed' }, grade });
    engine.renderer.bounds = { min: [-1, -1, -1], max: [1, 1, 1] };
    const U: Record<string, number[]> = {};
    let fs = '';
    const proto = gpu.Program.prototype as unknown as { set(name: string, v: Record<string, unknown>): void };
    const set = proto.set;
    proto.set = function (this: { made?: { label: string; fs: string } }, name: string, v: Record<string, unknown>): void {
      if (this.made?.label === 'present (graded)') {
        fs = this.made.fs;
        if (Array.isArray(v.vec4)) U[name] = [...(v.vec4 as number[])];
      }
      set.call(this, name, v);
    };
    try {
      engine.renderNow();
    } finally {
      proto.set = set;
      engine.dispose();
    }
    if (!U.u_gradeLift || !U.u_gradeGamma || !U.u_gradeGain) {
      problems.push(`no graded copy drawn (uniforms ${Object.keys(U).join(', ') || 'none'})`);
      break;
    }
    const at = fs.indexOf(gpu.GRADE_GLSL);
    if (!/vec3 c = texelFetch\(u_src, ivec2\(gl_FragCoord\.xy\), 0\)\.rgb \* u_gradeLift\.w;/.test(fs) || at < 0 || !fs.slice(at + gpu.GRADE_GLSL.length).trimStart().startsWith('o_color = vec4(clamp(c, 0.0, 1.0), 1.0);')) {
      problems.push('the graded copy is no longer exposure, GRADE_GLSL, clamp');
      break;
    }
    for (const rgb of colours) {
      const want = gradeByShaderText(gpu.GRADE_GLSL, rgb, U);
      const got = applyDisplayGrade(rgb, grade);
      const into: [number, number, number] = [rgb[0]!, rgb[1]!, rgb[2]!];
      const same = applyDisplayGrade(into, grade, into) === into && into.every((v, i) => v === got[i]);
      if (!same) problems.push('out aliasing the input differs');
      for (let i = 0; i < 3; i++) worst = Math.max(worst, Math.abs(got[i]! - want[i]!));
      cases++;
    }
  }
  const identity = [[0.25, 0.5, 0.75], [0, 1, 0.5]].every((c) => applyDisplayGrade(c, DEFAULT_DISPLAY_GRADE).every((v, i) => Math.abs(v - c[i]!) < 1e-15));
  if (!identity) problems.push('the default grade changes a colour');
  if (worst > 1e-12) problems.push(`twin and shader text differ by up to ${worst}`);
  if (problems.length) return fail(problems.slice(0, 4).join('; '));
  return pass(`applyDisplayGrade = exposure, the ${gpu.GRADE_GLSL.split(';').filter((s) => s.trim()).length} statements of GRADE_GLSL with the uniforms the device set, clamp: ${cases} colours × grades (worst ${worst.toExponential(1)}); default grade of core = gpu's and changes nothing`);
}

/** `dispose` of the engine's sky, atmosphere, cloud shadow and precipitation layers frees their GPU memory and hooks. */
async function layerDispose(): Promise<Result> {
  installPageStandIns();
  const problems: string[] = [];
  const notes: string[] = [];
  for (const kind of ['atmosphere', 'sky'] as const) {
    const live = new Map<number, string>();
    const state: FakeGlState = { width: 64, height: 48, lost: false, extensions: new Set(['EXT_clip_control', 'EXT_color_buffer_float', 'EXT_color_buffer_half_float']), live };
    const view = new PerspectiveOrbitRig({ fovYDeg: 50, minDistanceM: 1, maxDistanceM: 1000 }, { state: { yawDeg: 0, pitchDeg: -10, distance: 50 } });
    const engine = createEngine({
      canvas: fakeCanvas([], state),
      view,
      palette: definePalette({ a: '#808080' }),
      background: [0.1, 0.1, 0.1],
      environment: { mode: 'day', site: { latitudeDeg: 50, longitudeDeg: 0, dayOfYear: 200, utcOffsetHours: 0 }, hour: 13, animate: false, weather: { precipitation: 0.8 } },
      renderer: { depth: 'reversed' },
      ...(kind === 'atmosphere' ? { atmosphere: true, cloudShadows: true } : { sky: true }),
      precipitation: true,
    } as Parameters<typeof createEngine>[0]);
    engine.renderer.bounds = { min: [-5, -1, -5], max: [5, 3, 5] };
    const device = engine.renderer.device;
    try {
      engine.renderNow();
      const own = kind === 'atmosphere' ? [engine.atmosphere, engine.cloudShadows, engine.precipitation] : [engine.sky, engine.precipitation];
      if (own.some((l) => !l || typeof l.dispose !== 'function')) {
        problems.push(`${kind}: a layer is missing or has no dispose`);
        continue;
      }
      const before = device.memory();
      const liveBefore = live.size;
      const frameHooks = (engine.renderer as unknown as { frameHooks: unknown[] }).frameHooks;
      const hooks = frameHooks.length;
      for (const l of own) l!.dispose!();
      const after = device.memory();
      const hooksAfter = frameHooks.length;
      // Drawing on with the layers disposed draws nothing of theirs and throws nothing.
      engine.renderNow();
      for (const l of own) l!.dispose!();
      const again = device.memory();
      const freedTextures = before.textures - after.textures;
      const freedTargets = before.targets - after.targets;
      const expectHooks = kind === 'atmosphere' ? 2 : 1;
      if (hooks - hooksAfter !== expectHooks) problems.push(`${kind}: ${hooks - hooksAfter} frame hooks removed, expected ${expectHooks}`);
      if (kind === 'atmosphere' && (freedTextures <= 0 || freedTargets <= 0)) problems.push(`atmosphere: freed ${freedTextures} bytes of textures and ${freedTargets} of targets`);
      if (kind === 'sky' && (freedTextures !== 0 || freedTargets !== 0)) problems.push(`sky: memory changed by ${freedTextures + freedTargets} bytes`);
      if (JSON.stringify(again) !== JSON.stringify(after)) problems.push(`${kind}: a second dispose changed the memory`);
      if (kind === 'atmosphere') {
        const shadow = engine.cloudShadows!;
        if (shadow.texture !== null) problems.push('cloud shadows: a texture after dispose');
        if (shadow.slot.params.active) problems.push('cloud shadows: the slot still reads the texture');
        if (engine.atmosphere!.usesSkyTable) problems.push('atmosphere: still reads the sky table');
      }
      notes.push(`${kind}: ${freedTextures} bytes of textures and ${freedTargets} of targets freed, ${liveBefore - live.size} GL objects deleted, ${hooks - hooksAfter} frame hook(s) removed`);
    } finally {
      engine.dispose();
    }
  }
  if (problems.length) return fail(problems.join('; '));
  return pass(`${notes.join('; ')}; drawing on and a second dispose change nothing`);
}

export const HELPER_CASES: [string, () => Result | Promise<Result>][] = [
  ['light-phase', lightPhase],
  ['light-flicker-twin', lightFlickerTwin],
  ['light-edge-fade', lightEdgeFade],
  ['display-grade-twin', displayGradeTwin],
  ['layer-dispose', layerDispose],
];
